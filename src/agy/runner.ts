/**
 * agy/runner.ts — execute a subagent through the `agy` CLI.
 *
 * The counterpart to `runAgent`'s pi path, and the sibling of
 * `claude-code/runner.ts`. Where that builds a pi session and calls
 * `session.prompt()`, this spawns `agy` in print mode and translates its
 * `stream-json` output into the same pi messages, the same `RunOptions`
 * callbacks and the same `RunResult` — so the manager, widget, viewer,
 * transcript and usage accounting downstream are literally the same code.
 *
 * Transport: `--input-format stream-json`, one `user` event on stdin, stdin closed
 * immediately. That combination is documented and probed: "If an application
 * writes a final prompt and immediately closes the pipe, it still receives the
 * final `result` before the process terminates". It is chosen over `-p <prompt>`
 * because a prompt can be large (an inherited parent context alone can be tens of
 * kilobytes) and because the CLI DROPS a `-p` prompt in stream-input mode, so the
 * one transport would silently do nothing where the other works.
 *
 * Completion: the run ends on the FIRST `result` event. Unlike Claude Code, the
 * `agy` CLI gives one `result` per `user` message, so counting prompts against
 * results is right here — but there is only ever one prompt, because steering does
 * not go through stdin (see below), so the two rules coincide and the simpler one
 * wins.
 *
 * ## Steering
 *
 * `steer_subagent` works, by a different route than on either other backend. The
 * CLI's stdin accepts one message type (`user`), and a `user` message written
 * mid-turn is QUEUED and answered as a SECOND turn with its own `result`; the
 * interrupt events (`control_request`/`control_response`) are "not supported yet".
 * So the one channel that reaches a running turn is a hook: `PreInvocation` fires
 * before every model call, and a handler that prints `injectSteps` adds its text to
 * the model's context. This backend therefore gives every run a workspace holding
 * a `PreInvocation` hook that prints the pending instruction, and `steer` writes
 * that payload.
 *
 * Probed on 1.5.20: a steer written 5 s into a `sleep 14` command was injected as
 * soon as the command finished, and the model obeyed it instead of the follow-up
 * step it had planned. That is the same "after the current tool execution"
 * contract `steer_subagent` documents for the Claude Code backend. What no channel
 * here can do is interrupt a tool that is already running — only `abort` can, and
 * it ends the run.
 *
 * The payload is CLAIMED by the hook (`mv`) rather than read, so one write reaching
 * the CLI means exactly one injection; a static read re-injected it before every
 * later model call and produced the same answer three times over (probed). The
 * runner drives that: one instruction in flight, the rest queued, and the queue
 * pumped by the `system_message` step the CLI emits when it has taken one. That
 * step is also when the steer reaches the transcript — not when it was accepted,
 * so the transcript cannot claim the agent saw something it did not.
 *
 * **Turn limits.** With a steer channel available, `max_turns` behaves as it does
 * on the pi path: reaching it steers the agent to wrap up, and `graceTurns` more
 * turns is the hard abort. Before this channel existed the cap could only kill.
 *
 * **Cost.** A Google AI Pro subscription bills a quota, not tokens; the CLI
 * reports usage but no price. `cost` stays zero and the UI shows "no cost
 * reported", which is true.
 */

import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	closeSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { RunOptions, RunResult } from "../agent-runner.js";
import {
	BUILTIN_TOOL_NAMES,
	getAgentConfig,
} from "../agent-types.js";
import { runInChildSessionContext } from "../child-context.js";
import {
	withoutClaudeLoadedContext,
	withoutPiHarnessSections,
} from "../claude-code/context-files.js";
import { buildParentContext } from "../context.js";
import { DEFAULT_AGENTS } from "../default-agents.js";
import { detectEnv } from "../env.js";
import { buildAgentPrompt, type PromptExtras } from "../prompts.js";
import { preloadSkills } from "../skill-loader.js";
import type { SubagentType } from "../types.js";
import { AGY_BRIDGE, agyLoadedInstructionFiles, withoutPiAgentDirInstructions } from "./context-files.js";
import { toAgyDialect, withoutActiveAgentTag } from "./dialect.js";
import { resolveAgyModel } from "./model.js";
import {
	type AgyResultPayload,
	isAgyInitEvent,
	isAgyResultEvent,
	isAgyStepUpdateEvent,
	parseAgyStreamLine,
	stdinUserMessage,
} from "./protocol.js";
import { AgySession } from "./session.js";
import {
	AGY_DEFAULT_TOOLS,
	agyToolAllowList,
	withoutAgyDisallowedTools,
} from "./tools.js";
import { AgyMessageTranslator, type AgyTranslatedUsage } from "./translate.js";
import {
	type AgyWorkspace,
	agyTransport,
	createAgyWorkspace,
} from "./workspace.js";

/**
 * Values the pi runner already resolved, handed over rather than re-derived.
 *
 * `agent-runner.ts` owns the turn-limit and persistence settings (they live in
 * that module's state), and the runner is imported *by* it — so reading them here
 * would be a runtime import cycle. Passing them keeps the dependency
 * one-directional.
 */
export interface AgyRunnerContext {
	/** Effective turn cap, or undefined for unlimited. */
	maxTurns?: number;
	/**
	 * Turns of grace after the soft limit, from the `graceTurns` setting.
	 *
	 * Meaningful because this backend can steer: reaching `max_turns` asks the agent
	 * to wrap up, and only this many turns later is it stopped.
	 */
	graceTurns: number;
	/** Whether to persist a resumable sidecar for this run. */
	persistSession: boolean;
	/** Directory for that sidecar, when persisting. */
	sessionDir?: string;
	/** Existing sidecar to resume from (the `@agent-<name>` / reopen path). */
	resumeSessionFile?: string;
}

/** Outcome of driving one `agy` process to completion. */
interface DriveOutcome {
	aborted: boolean;
	/** True when the turn cap steered the agent to wrap up. */
	steered: boolean;
	failure?: string;
	responseText: string;
	structuredJson?: string;
	exitCode: number | null;
}

/**
 * The wrap-up instruction the turn cap hands the agent.
 *
 * Wording shared with the pi path and the Claude Code backend on purpose: an agent
 * that has seen either one recognises it, and a test asserting on it works against
 * all three.
 */
const WRAP_UP_STEER =
	"You have reached your turn limit. Wrap up immediately — provide your final answer now.";

/** Overridable for tests and for a non-PATH install. */
export function agyBinary(): string {
	return process.env.PI_SUBAGENTS_AGY_BIN?.trim() || "agy";
}

/**
 * Build the CLI argument vector.
 *
 * `--dangerously-skip-permissions` implements the documented decision that an
 * Antigravity subagent runs with the same autonomy as a pi subagent — in print
 * mode there is no human to answer a permission prompt, so the alternative is not
 * "safer", it is "the agent stalls". What an agent may call is bounded by the
 * Custom Agent's `tools:` frontmatter instead — a real boundary, unlike the
 * `AGENTS.md` transport, which can only ask (see `workspace.ts`).
 *
 * `--agent` names the run's Custom Agent, from the workspace. It is absent on the
 * `AGENTS.md` transport, which a structured-output run needs: a Custom Agent is
 * never offered the `finish` tool a schema is enforced through (probed on 1.5.22 —
 * the object came back as prose and `structured_output` was empty).
 */
export function buildAgyArgs(args: {
	/** The `agy/*` spec, without the prefix. */
	modelSpec: string;
	thinkingLevel?: string;
	/** Workspace directory for `--add-dir`, when one was materialised. */
	workspaceDir?: string;
	/** Custom Agent name for `--agent`, when the instructions became one. */
	agentName?: string;
	jsonSchema?: string;
	/** Antigravity conversation id, for `--conversation`. */
	conversationId?: string;
}): string[] {
	const argv = [
		"--output-format",
		"stream-json",
		"--input-format",
		"stream-json",
		"--dangerously-skip-permissions",
	];
	const selection = resolveAgyModel(args.modelSpec, args.thinkingLevel);
	argv.push("--model", selection.model);
	// Never alongside a spec that already names its rung: the CLI treats the pair as
	// a conflict and refuses to start.
	if (selection.effort) argv.push("--effort", selection.effort);
	if (args.workspaceDir) argv.push("--add-dir", args.workspaceDir);
	if (args.agentName) argv.push("--agent", args.agentName);
	if (args.conversationId) argv.push("--conversation", args.conversationId);
	if (args.jsonSchema) argv.push("--json-schema", args.jsonSchema);
	// Opt-in only. The CLI's default is `0` — wait until the turn completes — which is
	// what a pi subagent expects, and a real turn can take minutes (probed: 23 s for
	// one tool round trip). Setting a default here would cut healthy runs short; setting
	// nothing leaves a wedged CLI able to hold the subagent open indefinitely, which
	// this backend cannot otherwise bound because it has no interrupt channel. A
	// machine that wants that bound exports this and the CLI reports `print_timeout`
	// with the partial answer, which the runner surfaces as a failure.
	const printTimeout = process.env.PI_SUBAGENTS_AGY_PRINT_TIMEOUT?.trim();
	if (printTimeout) argv.push("--print-timeout", printTimeout);
	return argv;
}

/**
 * The `AGENTS.md` a run is given on the `agents-md` transport: the system prompt,
 * then the tool policy.
 *
 * That transport exists for structured-output runs (a Custom Agent is not offered
 * the `finish` tool a schema is enforced through) and as the retreat from the
 * custom-agent surcharge. Its policy section is ADVICE, not a boundary: with
 * `--dangerously-skip-permissions` in play the CLI will not stop a component that
 * was not listed, so the text shapes what the prompt asks for rather than what the
 * agent can do. Every other run gets an enforced `tools:` list instead — see
 * `workspace.ts`.
 *
 * One file for the whole run, so the sidecar can carry it forward verbatim and a
 * resumed conversation is handed back exactly the instructions it started with.
 */
export function buildAgentsMd(
	systemPrompt: string,
	allowedTools: readonly string[],
	options: { schema?: boolean } = {},
): string {
	// A schema is enforced through the CLI's own `finish` tool, so a run with one has
	// to be allowed to call it: "do not call any other tool" otherwise forbids the
	// one call that ends the run correctly.
	const finish = options.schema
		? " The one exception is `finish`, which returns your final answer."
		: "";
	const policy = allowedTools.length
		? `You may use only these Antigravity components: ${allowedTools.join(
				", ",
			)}. Do not call any other tool, and do not attempt an action these cannot express.${finish}`
		: `You have no Antigravity components available. Do not read, modify or run anything; work from what you are told.${finish}`;
	return [systemPrompt.trim(), "", "## Tool policy", "", policy, ""].join("\n");
}

/**
 * The resumable sidecar for an Antigravity run.
 *
 * Deliberately NOT a pi session file: it records the one thing needed to continue
 * this conversation, which is the CLI's own conversation id. It exists so
 * `Record.sessionFile` is populated, because that field is what the
 * `@agent-<name>` reopen path tests with `existsSync` before trying to resume.
 */
interface AgySessionSidecar {
	type: "pi-subagents:agy-session";
	agyConversationId: string;
	model: string;
	cwd: string;
	/**
	 * The `AGENTS.md` this run was given.
	 *
	 * Carried because a context file is read on every run rather than fixed into the
	 * conversation: a resume that did not rewrite it lost the instructions (probed).
	 * Optional because a sidecar written before this field existed has no text to
	 * restore, and resumes into exactly the behaviour it had.
	 */
	systemPrompt?: string;
	/**
	 * Which transport carried those instructions.
	 *
	 * Recorded because the choice decides the argv: an `agent-file` resume has to
	 * write the same Custom Agent and pass `--agent` again, and reading the text
	 * without the transport would restore the prompt through the wrong mechanism
	 * (an `AGENTS.md`, which would then outrank it). Absent on a sidecar written
	 * before the transport existed; that resume keeps the old behaviour.
	 */
	transport?: "agent-file" | "agents-md";
	/** The components the Custom Agent declared — an enforced list, so it travels. */
	tools?: string[];
}

/**
 * How much of a candidate file to inspect.
 *
 * Bounded on purpose: `readAgySidecar` also runs on the PI path (a resume has to
 * ask which backend owns the file it was handed), where the path is usually a pi
 * session transcript that can be many megabytes. A sidecar is one small JSON
 * object, so the first 64 KB settle it either way.
 */
const SIDECAR_PROBE_BYTES = 64 * 1024;

/** The marker that identifies a sidecar, and its `type` field. */
const SIDECAR_TYPE = "pi-subagents:agy-session";

/** How a sidecar OPENS, so the sniff cannot be fooled by a mention further in. */
const SIDECAR_HEAD = /^\s*\{\s*"type"\s*:\s*"pi-subagents:agy-session"/;

/** Read at most `SIDECAR_PROBE_BYTES` from the start of a file. */
function readPrefix(path: string): string | undefined {
	let fd: number | undefined;
	try {
		fd = openSync(path, "r");
		const buffer = Buffer.allocUnsafe(SIDECAR_PROBE_BYTES);
		const read = readSync(fd, buffer, 0, SIDECAR_PROBE_BYTES, 0);
		return buffer.subarray(0, read).toString("utf-8");
	} catch {
		return undefined;
	} finally {
		if (fd !== undefined) {
			try {
				closeSync(fd);
			} catch {
				/* already closed */
			}
		}
	}
}

/** True when `path` is a sidecar this module wrote (or could have written). */
export function isAgySidecar(path: string | undefined): boolean {
	return Boolean(path && readAgySidecar(path));
}

/**
 * Read an Antigravity sidecar.
 *
 * Exported because `agent-runner` has to know which backend owns a resume before
 * it picks one: the `@agent-<name>` reopen path re-resolves a model from the
 * agent's current defaults rather than remembering the backend the original run
 * used, so the FILE is the only authority on that.
 */
export function readAgySidecar(path: string): AgySessionSidecar | undefined {
	try {
		const prefix = readPrefix(path);
		if (prefix === undefined) return undefined;
		// A sidecar now carries the run's instructions, so it can outgrow the probe and
		// a prefix parse would fail on truncated JSON — quietly losing resume. Sniff the
		// type from the START of the prefix (the field order `writeSidecar` produces),
		// then read the whole file. A multi-megabyte pi transcript that merely MENTIONS
		// the marker further in must not trigger a whole-file read.
		const text = SIDECAR_HEAD.test(prefix)
			? readFileSync(path, "utf-8")
			: prefix;
		const parsed = JSON.parse(text) as AgySessionSidecar;
		if (parsed?.type !== SIDECAR_TYPE) return undefined;
		return typeof parsed.agyConversationId === "string" &&
			parsed.agyConversationId
			? parsed
			: undefined;
	} catch {
		return undefined;
	}
}

function writeSidecar(path: string, data: AgySessionSidecar): void {
	try {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, JSON.stringify(data), "utf-8");
	} catch {
		// A run that cannot persist is still a successful run; it just is not
		// resumable, which is the same position an in-memory pi session is in.
	}
}

/**
 * Spawn an `agy` process, wire it to the session façade, and resolve once it has
 * fully exited and its streams have closed.
 *
 * `close` rather than `exit` on purpose: `exit` can fire with stdout still
 * buffered, which would truncate the tail of a transcript — including the `result`
 * event that carries the run's usage.
 */
async function driveAgyProcess(opts: {
	args: string[];
	cwd: string;
	initialPrompt: string;
	translator: AgyMessageTranslator;
	session: AgySession;
	/** The run's workspace, whose steer hook is how a steer reaches the model. */
	workspace: AgyWorkspace;
	signal?: AbortSignal;
	maxTurns?: number;
	graceTurns: number;
	/**
	 * Installed before the process starts so the translator's `turn_end` can be
	 * routed into the cap enforcement below. The translator is built by the caller
	 * (it owns the message array the session façade exposes), so the handler has to
	 * be handed across rather than closed over.
	 */
	bindTurnLimit?: (handler: (turns: number) => void) => void;
}): Promise<DriveOutcome> {
	const { translator, session } = opts;
	let aborted = false;
	let softLimitReached = false;
	let failure: string | undefined;
	let structuredJson: string | undefined;
	let runResultText = "";
	let processClosed = false;
	/** True once a `result` event has been handled, whatever the process does next. */
	let resultSeen = false;
	/**
	 * The instruction written to the workspace that the CLI has not acknowledged yet.
	 *
	 * One at a time on purpose: the hook CLAIMS the payload, so a second write before
	 * the first is claimed would replace it and the model would never see the first.
	 */
	let steerInFlight: string | undefined;
	const steerQueue: string[] = [];

	/** Write the next queued instruction, unless one is already waiting to be taken. */
	function pumpSteer(): void {
		if (steerInFlight || resultSeen || processClosed) return;
		const next = steerQueue.shift();
		if (next === undefined) return;
		steerInFlight = next;
		try {
			opts.workspace.writeSteer(next);
		} catch {
			// A workspace that vanished under us loses the steer, not the run.
			steerInFlight = undefined;
		}
	}

	const child = await runInChildSessionContext(
		async () =>
			spawn(agyBinary(), opts.args, {
				cwd: opts.cwd,
				stdio: ["pipe", "pipe", "pipe"],
			}) as ChildProcessWithoutNullStreams,
	);

	const done = new Promise<void>((resolve) => {
		child.on("close", () => {
			processClosed = true;
			resolve();
		});
		// A spawn failure (ENOENT) emits "error"; on some Node versions "close" never
		// follows, so resolving on both keeps the run from hanging forever.
		child.on("error", () => {
			processClosed = true;
			resolve();
		});
	});

	// A write to stdin that loses the race with the child exiting fails
	// ASYNCHRONOUSLY, as an "error" event — no try/catch around the write can see
	// it, and an unhandled EPIPE takes the whole pi process down. The exit path
	// below reports the outcome, so the error itself is only ever swallowed.
	child.stdin.on("error", () => undefined);

	/** SIGTERM now, SIGKILL if the CLI has not gone in two seconds. */
	function stop(): void {
		if (processClosed) return;
		try {
			child.kill("SIGTERM");
		} catch {
			/* already gone */
		}
		setTimeout(() => {
			if (processClosed) return;
			try {
				child.kill("SIGKILL");
			} catch {
				/* already gone */
			}
		}, 2000).unref?.();
	}

	/**
	 * The turn cap, in two phases as on the pi path.
	 *
	 * The soft phase steers — which this backend can now do (see the module note) —
	 * and `graceTurns` later the run is stopped. `aborted` rather than `failure` for
	 * the hard phase, because `RunResult.failure` is documented as the FINAL
	 * assistant turn's failure and no turn failed here; the pi path's hard abort is
	 * reported the same way.
	 */
	function enforceTurnLimit(turns: number): void {
		const maxTurns = opts.maxTurns;
		if (maxTurns == null) return;
		// The cap is meaningless once the conversation is over, and a wrap-up steer
		// written after the result would ask for a turn nobody reads.
		if (resultSeen || processClosed || aborted) return;
		if (!softLimitReached && turns >= maxTurns) {
			softLimitReached = true;
			steerQueue.push(WRAP_UP_STEER);
			pumpSteer();
			return;
		}
		if (softLimitReached && turns >= maxTurns + opts.graceTurns) {
			aborted = true;
			stop();
		}
	}

	// The caller owns the translator, so the cap handler has to be published to it.
	opts.bindTurnLimit?.(enforceTurnLimit);

	session.setHooks({
		abort: () => {
			aborted = true;
			stop();
		},
		// Queued rather than written straight through: only one instruction can be in
		// the workspace at a time, and push-then-pump keeps the order the caller sent
		// them in.
		steer: (message) => {
			steerQueue.push(message);
			pumpSteer();
		},
	});

	// Forward an external abort signal (the manager's /subagents stop, or the parent's
	// Esc) into the same stop path.
	const onAbortSignal = () => {
		aborted = true;
		stop();
	};
	if (opts.signal) {
		if (opts.signal.aborted) onAbortSignal();
		else opts.signal.addEventListener("abort", onAbortSignal, { once: true });
	}

	/** Apply a `result` event: the run's authoritative outcome. */
	function handleResult(event: AgyResultPayload): void {
		if (resultSeen) return;
		resultSeen = true;
		if (event.conversation_id) session.conversationId = event.conversation_id;
		if (typeof event.response === "string" && event.response.trim())
			runResultText = event.response;
		if (event.structured_output !== undefined) {
			try {
				structuredJson = JSON.stringify(event.structured_output);
			} catch {
				structuredJson = undefined;
			}
		}
		const status = event.status ?? "";
		if (status && status !== "SUCCESS") {
			// `finished_reason` explains an early end (`print_timeout`, `interrupted`,
			// `error`) and is omitted on a clean finish, so it only ever adds detail.
			const reason = event.finished_reason ? ` (${event.finished_reason})` : "";
			failure =
				event.error?.trim() ||
				runResultText.trim() ||
				`Antigravity ended the run: ${status}${reason}`;
		}
		// Close the final turn before the process teardown can, so the last turn's
		// usage is reported exactly once and in order.
		translator.finish();
		// NOW the process is finished with its work and has only to exit: stdin is
		// already closed, so it should go on its own. This is the backstop for a wedged
		// CLI, and it deliberately starts here rather than at spawn time — a turn can
		// legitimately take minutes (probed: a single tool round trip ran 23 s), so a
		// kill timer started earlier would execute a healthy run mid-answer and report it
		// as `interrupted`.
		setTimeout(() => stop(), 10_000).unref?.();
	}

	child.stdout.setEncoding("utf-8");
	let buffer = "";
	child.stdout.on("data", (chunk: string) => {
		buffer += chunk;
		let index = buffer.indexOf("\n");
		while (index >= 0) {
			const line = buffer.slice(0, index);
			buffer = buffer.slice(index + 1);
			index = buffer.indexOf("\n");
			const event = parseAgyStreamLine(line);
			if (!event) continue;
			// Once the run has been stopped, whatever the CLI had already flushed is not
			// part of this run. The turn cap exists to bound what the transcript records,
			// so counting a turn that arrived after our own SIGTERM would defeat it — and
			// an INTERRUPTED result from that same teardown would report a failure for a
			// stop the user asked for.
			if (aborted) continue;
			if (isAgyInitEvent(event)) {
				// The id sits at the top level of the envelope, with a copy inside `init` on
				// some releases; either is authoritative for the conversation started here.
				const inner = event.init?.conversation_id;
				const id =
					event.conversation_id ??
					(typeof inner === "string" ? inner : undefined);
				if (id) session.conversationId = id;
				continue;
			}
			// The CLI took the instruction we put in its workspace: that is the only
			// acknowledgement a steer ever gets, and the moment it is true the transcript
			// can say so. Then hand it the next queued one.
			if (
				isAgyStepUpdateEvent(event) &&
				event.step_update?.step_type === "system_message"
			) {
				if (steerInFlight !== undefined) {
					translator.recordSteer(steerInFlight);
					steerInFlight = undefined;
					session.emit({ type: "message_update" });
					pumpSteer();
				}
				continue;
			}
			if (isAgyResultEvent(event)) {
				handleResult(event.result ?? {});
				session.emit({ type: "result" });
				continue;
			}
			if (translator.handle(event)) session.emit({ type: "message_update" });
		}
		// A trailing line with no newline is incomplete JSON; it is picked up when
		// the rest arrives, or dropped at exit.
	});

	let stderr = "";
	child.stderr.setEncoding("utf-8");
	child.stderr.on("data", (chunk: string) => {
		stderr += chunk;
	});
	child.on("error", (err) => {
		failure ??= `Could not run the agy CLI (${agyBinary()}): ${err.message}`;
	});

	// Kick off the turn and close stdin. The CLI runs the turn to completion and
	// then exits; it would otherwise sit waiting for a prompt that never comes.
	try {
		if (child.stdin.writable)
			child.stdin.write(stdinUserMessage(opts.initialPrompt));
		child.stdin.end();
	} catch {
		// A closed stdin means the CLI is already gone; the exit path reports it.
	}

	// A steer that arrived while the agent was still starting has been held by the
	// session; it goes into the workspace now, after the prompt it redirects.
	session.flushPendingSteers();

	// The result ends the run and the process is expected to exit on its own; the
	// post-result watchdog in `handleResult` covers a CLI that does not.
	await done;

	if (opts.signal) opts.signal.removeEventListener("abort", onAbortSignal);
	translator.finish();

	// Only a run with no result to report is judged by its exit code. A run whose
	// result already landed has succeeded whatever the process did afterwards —
	// including our own SIGTERM, which leaves `exitCode` null.
	if (!failure && !resultSeen && !aborted) {
		if (child.exitCode !== 0) {
			const detail = stderr
				.trim()
				.split("\n")
				.filter((line) => line.trim() && !line.startsWith("Print mode:"))
				.slice(-3)
				.join(" ")
				.trim();
			failure = detail || `agy CLI exited with code ${child.exitCode}`;
		} else {
			// Exit 0 with no `result` at all. The `result` event IS the completion
			// signal, so a clean exit that never sent one produced no answer — reporting
			// that as a successful empty run would hide a broken CLI behind a blank
			// agent.
			failure =
				"The agy CLI exited without sending a result event, so the run produced no answer. " +
				"Re-run with PI_SUBAGENTS_AGY_BIN unset to use the CLI on PATH, and check `agy -p 'hi'`.";
		}
	}

	return {
		aborted,
		steered: softLimitReached,
		failure,
		responseText: runResultText.trim() || translator.responseText(),
		structuredJson,
		exitCode: child.exitCode,
	};
}

export async function runAgyAgent(
	ctx: ExtensionContext,
	type: SubagentType,
	prompt: string,
	options: RunOptions,
	runnerCtx: AgyRunnerContext,
): Promise<RunResult> {
	const agentConfig = getAgentConfig(type);
	const effectiveCwd = options.cwd ?? ctx.cwd;
	const configCwd = options.configCwd ?? effectiveCwd;
	const model = options.model;
	if (!model) throw new Error("runAgyAgent requires a resolved model");

	const env = await detectEnv(options.pi, effectiveCwd);
	// The CLI loads its own AGENTS.md/GEMINI.md chain and `.agents/` rules for
	// `effectiveCwd`; a file it will load is dropped from the inherited copy rather
	// than sent twice. pi's description of itself (its tools, their rules, its docs
	// and skills) goes too: the CLI brings its own, and the child cannot call pi's.
	// pi's own directive files go further out still — they are addressed to pi's
	// tools and say nothing an `agy` child can act on.
	const parentSystemPrompt = withoutPiAgentDirInstructions(
		withoutPiHarnessSections(
			withoutClaudeLoadedContext(
				ctx.getSystemPrompt(),
				agyLoadedInstructionFiles(effectiveCwd),
			),
		),
	);

	const extras: PromptExtras = { bridge: AGY_BRIDGE };
	if (options.worktreeBase) extras.worktreeBase = options.worktreeBase;

	// Same skill preloading the pi path does, so `skills:` means the same thing.
	const skills = options.isolated ? false : agentConfig?.skills;
	if (Array.isArray(skills)) {
		const loaded = preloadSkills(skills, configCwd);
		if (loaded.length > 0) extras.skillBlocks = loaded;
	}

	// No memory block, even for an agent that sets `memory:`. That block is pi's
	// protocol — a directory, a MEMORY.md index, a frontmatter format and a promise
	// that it persists across pi sessions — and none of it exists for a scripted
	// `agy -p` call. Sending it would ask the model to maintain a system it cannot
	// see and would describe another harness on the way. A run that needs context
	// gets it in the prompt or in the repository, like any script would.

	let systemPrompt: string;
	// The dialect applies to the AGENT's own text, never to the assembled prompt:
	// rewriting inherited or project text is not ours to do (see `dialect.ts`).
	const withDialect = <T extends { systemPrompt?: string }>(config: T): T => ({
		...config,
		systemPrompt: toAgyDialect(config.systemPrompt ?? ""),
	});
	if (agentConfig) {
		systemPrompt = buildAgentPrompt(
			withDialect(agentConfig),
			effectiveCwd,
			env,
			parentSystemPrompt,
			extras,
		);
	} else {
		const fallback = DEFAULT_AGENTS.get("general-purpose");
		if (!fallback)
			throw new Error(
				`No fallback config available for unknown type "${type}"`,
			);
		systemPrompt = buildAgentPrompt(
			withDialect({ ...fallback, name: type }),
			effectiveCwd,
			env,
			parentSystemPrompt,
			extras,
		);
	}

	// The marker is pi's contract with its own extensions; this CLI has none.
	systemPrompt = withoutActiveAgentTag(systemPrompt);

	// Report the same frontmatter mistakes the pi path reports, so a typo'd `tools:`
	// entry is no quieter just because the backend differs. Antigravity has no tool
	// vocabulary of its own to accept here — an agent file written in that dialect
	// would name `read_file`, which `custom-agents.ts` does not know either — so the
	// test is pi's list alone.
	if (agentConfig?.builtinToolNames?.length) {
		for (const name of agentConfig.builtinToolNames) {
			if (!BUILTIN_TOOL_NAMES.includes(name)) {
				options.onToolActivity?.({
					type: "end",
					toolName: `tools-error:tool "${name}" requested by agent "${type}" is not a known built-in`,
				});
			}
		}
	}

	const thinkingLevel = options.thinkingLevel ?? agentConfig?.thinking;

	const resumeSidecar = runnerCtx.resumeSessionFile
		? readAgySidecar(runnerCtx.resumeSessionFile)
		: undefined;

	// Sidecar path for THIS run. Reused when resuming so a continuation overwrites
	// the record in place rather than accumulating one file per resume. Only a file
	// that parsed as a sidecar is reused: overwriting a path we could not read — a
	// pi session file, say — would destroy a conversation.
	const sidecarPath = runnerCtx.persistSession
		? resumeSidecar
			? runnerCtx.resumeSessionFile
			: runnerCtx.sessionDir
				? join(runnerCtx.sessionDir, `agy-${randomUUID()}.json`)
				: undefined
		: undefined;

	/**
	 * Set by the driver, which owns the turn-cap behaviour. Routed through a mutable
	 * binding because the translator needs it at construction but the driver only
	 * exists once the arguments are built.
	 */
	let turnLimitHandler: ((turns: number) => void) | undefined;

	const translator = new AgyMessageTranslator(model, {
		onTextDelta: options.onTextDelta,
		onToolActivity: options.onToolActivity,
		onAssistantUsage: (usage: AgyTranslatedUsage) =>
			options.onAssistantUsage?.(usage),
		onTurnEnd: (turns) => {
			options.onTurnEnd?.(turns);
			// One pi event per completed turn, exactly as the pi path emits it.
			// `output-file.ts` flushes the `.output` transcript on this event, so
			// omitting it would hold the whole transcript back until the run ended.
			session.emit({ type: "turn_end" });
			turnLimitHandler?.(turns);
		},
	});

	// What this agent may call, in Antigravity's component names: the ENFORCED
	// `tools:` list on the agent-file transport, and the text `buildAgentsMd` states
	// on the `AGENTS.md` one. See `workspace.ts` for why the two transports exist.
	const allowedTools = withoutAgyDisallowedTools(
		agyToolAllowList(agentConfig?.builtinToolNames, {
			wildcard: agentConfig?.toolsWildcard,
		}),
		agentConfig?.disallowedTools,
	);

	// A Custom Agent by default (smaller prompt, and `tools:` is a boundary), the
	// workspace's `AGENTS.md` when this run asked for a schema — `--agent` withholds
	// the `finish` tool a schema is enforced through (see `workspace.ts`).
	const transport = agyTransport({
		schema: options.structuredOutput !== undefined,
	});
	const instructions =
		transport === "agent-file"
			? systemPrompt
			: buildAgentsMd(systemPrompt, allowedTools, {
					schema: options.structuredOutput !== undefined,
				});

	const session = new AgySession({
		messages: translator.messages,
		model,
		cwd: effectiveCwd,
		sessionFile: sidecarPath,
		thinkingLevel,
		// Reopening a sidecar continues THAT conversation: without the id the CLI
		// starts a new one and the write below overwrites the old record.
		conversationId: resumeSidecar?.agyConversationId,
		// Kept on the session as well as the sidecar: an aborted run writes no
		// sidecar, and a resume must still be handed the instructions — and the
		// transport that carried them, or a restricted agent resumes unrestricted.
		systemPrompt: instructions,
		agyTransport: transport,
		agyTools: allowedTools,
		// Having a sidecar path IS being resumable: the sidecar is the record this
		// extension needs to reopen the conversation later.
		persisted: Boolean(sidecarPath),
	});

	// The prompt is the transcript's first entry, exactly as it is for a pi session
	// — `output-file.ts` starts writing at index 1 on that assumption.
	let effectivePrompt = prompt;
	if (options.inheritContext) {
		const parentContext = buildParentContext(ctx);
		if (parentContext) effectivePrompt = parentContext + prompt;
	}
	translator.messages.push({
		role: "user",
		content: effectivePrompt,
		timestamp: Date.now(),
	});

	// The instructions and the steer hook are per-run configuration, removed in the
	// `finally` below. Exactly one of the two instruction files is written: an
	// `AGENTS.md` would outrank the agent file's body if both were.
	const runId = randomUUID();
	const workspace = createAgyWorkspace({
		runId,
		systemPrompt: instructions,
		agent:
			transport === "agent-file"
				? { tools: allowedTools, description: `pi subagent (${type})` }
				: undefined,
	});

	// What the CLI is asked: the task alone. The transcript already holds the same
	// text, because that is what the agent was asked.
	const promptForCli = effectivePrompt;

	const outcome = await (async () => {
		try {
			const args = buildAgyArgs({
				modelSpec: model.id,
				thinkingLevel,
				workspaceDir: workspace.dir,
				agentName: workspace.agentName,
				// A reopened sidecar continues its own conversation.
				conversationId: resumeSidecar?.agyConversationId,
				jsonSchema: options.structuredOutput
					? JSON.stringify(options.structuredOutput.schema)
					: undefined,
			});

			// Publish the session before driving the process: the manager wires abort
			// and output streaming off `onSessionCreated`, so a stop arriving during the
			// first turn has to land on a live session.
			options.onSessionCreated?.(session as unknown as RunResult["session"]);

			return await driveAgyProcess({
				args,
				cwd: effectiveCwd,
				initialPrompt: promptForCli,
				translator,
				session,
				workspace,
				signal: options.signal,
				maxTurns: runnerCtx.maxTurns,
				graceTurns: runnerCtx.graceTurns,
				bindTurnLimit: (handler) => {
					turnLimitHandler = handler;
				},
			});
		} finally {
			workspace.cleanup();
		}
	})();

	// Persist the sidecar once the run has a conversation id, so a later resume can
	// reach it. Written after the fact because the id only exists mid-run.
	if (sidecarPath && session.conversationId && !outcome.aborted) {
		writeSidecar(sidecarPath, {
			type: SIDECAR_TYPE,
			agyConversationId: session.conversationId,
			model: model.id,
			cwd: effectiveCwd,
			systemPrompt: instructions,
			transport,
			tools: allowedTools,
		});
	}

	session.close();

	return {
		responseText: outcome.responseText,
		session: session as unknown as RunResult["session"],
		aborted: outcome.aborted,
		steered: outcome.steered,
		failure: outcome.failure,
		...(outcome.structuredJson !== undefined
			? { structuredJson: outcome.structuredJson }
			: {}),
	};
}

/**
 * Continue an existing Antigravity conversation.
 *
 * Reuses the session's own message array so the transcript stays one continuous
 * conversation, and resumes by the CLI's conversation id rather than by replaying
 * history — the CLI holds the real context.
 *
 * The workspace IS given the instructions again, rebuilt from the sidecar: a
 * context file is read per run rather than fixed into the conversation, so a
 * continuation without it loses the prompt the original run was given (probed —
 * the same conversation answered from its own judgement once `AGENTS.md` was
 * gone). A sidecar written before that field existed has nothing to restore and
 * resumes exactly as it did before.
 */
export async function resumeAgyAgent(
	session: AgySession,
	prompt: string,
	options: {
		onToolActivity?: (activity: {
			type: "start" | "end";
			toolName: string;
		}) => void;
		onAssistantUsage?: (usage: AgyTranslatedUsage) => void;
		signal?: AbortSignal;
	} = {},
): Promise<{ text: string; failure?: string }> {
	if (!session.conversationId) {
		return {
			text: "",
			failure: "This Antigravity session has no conversation id to resume.",
		};
	}
	// A resume spawns a new process that must load the conversation from the CLI's
	// own store, so a run that was never persisted cannot be continued. Say that,
	// rather than relaying the CLI's error.
	if (!session.persisted) {
		return {
			text: "",
			failure:
				"This Antigravity session was not persisted to disk, so it cannot be resumed.",
		};
	}

	// A resumed run re-spawns the process but reuses the SESSION, so event delivery
	// has to be turned back on — and the instructions are written again from the
	// sidecar, because a context file is read per run rather than kept by the
	// conversation.
	session.reopen();

	const translator = new AgyMessageTranslator(
		session.model,
		{
			onToolActivity: options.onToolActivity,
			onAssistantUsage: (usage: AgyTranslatedUsage) =>
				options.onAssistantUsage?.(usage),
			// Same event the spawn path emits, for the same reason: without it the
			// continuation's `.output` transcript is not streamed until the run ends.
			onTurnEnd: () => session.emit({ type: "turn_end" }),
		},
		session.messages,
	);
	translator.messages.push({
		role: "user",
		content: prompt,
		timestamp: Date.now(),
	});

	// Always materialised: the workspace carries the steer hook, and it also carries
	// the instructions and the transport that delivered them, neither of which a
	// context file keeps across runs.
	const sidecarFile = session.sessionManager.getSessionFile();
	const sidecar = sidecarFile ? readAgySidecar(sidecarFile) : undefined;
	// The live session wins: its fields belong to THIS run, and a reopen gets them
	// from its own sidecar anyway. Preferring the record would let a run that was
	// aborted mid-way hand the next resume the previous run's prompt and tools.
	//
	// `PI_SUBAGENTS_AGY_TRANSPORT=agents-md` still applies first: that is a
	// machine-level decision about billing, not a property of the conversation.
	const transport =
		agyTransport() === "agents-md"
			? "agents-md"
			: (session.agyTransport ?? sidecar?.transport ?? "agents-md");
	const workspace = createAgyWorkspace({
		runId: randomUUID(),
		systemPrompt: session.systemPrompt ?? sidecar?.systemPrompt,
		agent:
			transport === "agent-file"
				? {
						// An agent file's `tools:` is a boundary, so a resume declares the same one.
						// A record that carries no list predates the transport and resolves to
						// `agents-md` above; the fallback keeps a damaged one from silently
						// narrowing a run to no tools at all.
						tools:
							session.agyTools ?? sidecar?.tools ?? [...AGY_DEFAULT_TOOLS],
					}
				: undefined,
	});

	try {
		const args = buildAgyArgs({
			modelSpec: session.model.id,
			thinkingLevel: session.thinkingLevel,
			workspaceDir: workspace.dir,
			// The agent file is re-supplied because the transport is a property of the
			// process, not something the conversation remembers. No `--json-schema`: a
			// schema belongs to the original request, not to the continuation.
			agentName: workspace.agentName,
			conversationId: session.conversationId,
		});

		const outcome = await driveAgyProcess({
			args,
			cwd: session.sessionManager.getCwd(),
			initialPrompt: prompt,
			translator,
			session,
			workspace,
			signal: options.signal,
			maxTurns: undefined,
			// A continued conversation has no cap of its own — the spawn path owned it.
			graceTurns: 0,
		});

		// An ABORTED run writes no sidecar, so its continuation is the first chance to
		// record the conversation. Without this the next reopen has no id at all and
		// silently starts over — the same loss the reopen fix addressed from the other
		// side.
		const sidecarPath = session.sessionManager.getSessionFile();
		if (sidecarPath && session.conversationId && !outcome.aborted) {
			writeSidecar(sidecarPath, {
				type: SIDECAR_TYPE,
				agyConversationId: session.conversationId,
				model: session.model.id,
				cwd: session.sessionManager.getCwd(),
				...(session.systemPrompt
					? { systemPrompt: session.systemPrompt }
					: {}),
				// The transport travels too, so a second resume rebuilds the same one rather
				// than reading the text back into the wrong mechanism.
				...(session.agyTransport ? { transport: session.agyTransport } : {}),
				...(session.agyTools ? { tools: session.agyTools } : {}),
			});
		}

		return { text: outcome.responseText, failure: outcome.failure };	} finally {
		workspace.cleanup();
		// Back to settled, as `runAgyAgent` leaves it, so the next resume re-opens
		// explicitly rather than relying on a stale flag.
		session.close();
	}
}
