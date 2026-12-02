/**
 * agy/workspace.ts — the throwaway Antigravity workspace a run is given.
 *
 * The `agy` CLI has no flag for a system prompt, and none for telling a running
 * agent something new. What it has is a workspace: a folder whose `AGENTS.md`
 * carries a run's instructions and whose `.agents/` carries hook configuration,
 * and `--add-dir` makes a folder one. So each run materialises a small temp
 * directory:
 *
 *   <tmp>/pi-subagents-agy-<run>/.agents/hooks.json      the steer hook
 *   <tmp>/pi-subagents-agy-<run>/.agents/pi-steer.sh     claims a pending steer
 *   <tmp>/pi-subagents-agy-<run>/.agents/pi-steer.json   the steer itself
 *
 * and then exactly one of:
 *
 *   <tmp>/pi-subagents-agy-<run>/.agents/agents/pi-<run>.md   the instructions, as
 *                                                       a Custom Agent (`--agent`)
 *   <tmp>/pi-subagents-agy-<run>/AGENTS.md               the instructions, as a
 *                                                       context file
 *
 * and passes `--add-dir <tmp>/pi-subagents-agy-<run>`. Probed on 1.5.20: a context
 * file in an ADDED directory is discovered (the run's cwd was elsewhere and the
 * instruction was obeyed), the working directory is unaffected, and a
 * `PreInvocation` hook's `injectSteps` reaches the model mid-run.
 *
 * ## Two ways to carry the instructions, and the switch between them
 *
 * A workspace can say what the run is in either of two places, and the choice is
 * the run's, not this module's:
 *
 *   - **A Custom Agent** (`.agents/agents/<name>.md` + `--agent <name>`) is the
 *     default. Its body is the prompt and its `tools:` frontmatter is a real
 *     boundary — the CLI does not register a component the agent did not declare,
 *     so `tools: read` cannot reach the shell (probed: an agent restricted to
 *     `read_file` answered that it could not run commands rather than running
 *     one). It is also the cheaper transport: the generated agent's prompt is
 *     ~3.3k input tokens against the default agent's ~10.7k.
 *   - **`AGENTS.md`** is what a structured-output run uses, because `--agent` and
 *     `--json-schema` do not compose: a Custom Agent is never offered the CLI's
 *     `finish` tool, which is what enforces a schema. Probed on 1.5.22, a schema
 *     run through an agent file printed the object four times as prose and left
 *     `structured_output` empty. Its tool list is advice, not a boundary (see
 *     `buildAgentsMd`). `PI_SUBAGENTS_AGY_TRANSPORT=agents-md` forces this path
 *     for every run.
 *
 * Google's guidance is followed here, not worked around: a custom agent with a
 * `tools:` list and hooks in `.agents/` are documented customization mechanisms,
 * and Antigravity's Terms of Service name custom agents, hooks and skills as
 * permitted configuration (item 6). The reason this module once avoided agent files
 * was billing: from 1.5.17 a session started through `.agents/agents/*` is
 * *reported* to bill at 4.00x per token
 * (google-antigravity/antigravity-cli#1890, closed "intentional"). Measured twice
 * in print mode on this machine — 1.5.20 and 1.5.22, against a Google AI Pro
 * subscription — the multiplier is absent: the agent-file run consumed 0.00004387
 * of the weekly Gemini window for 3,337 tokens against 0.00013644 for 10,753 on the
 * default agent, i.e. **~1.04x per token and ~3.2x less quota per run**. Print mode
 * is not the transport #1890 measured (`agy acp`), so if upstream extends the
 * surcharge this way it shows up as a smaller `remaining_fraction` on
 * `agy usage`; `PI_SUBAGENTS_AGY_TRANSPORT=agents-md` is the one-variable
 * retreat.
 *
 * Two consequences are not obvious:
 *
 *   - An `AGENTS.md` is read on EVERY run, where a custom agent's prompt is the
 *     session's own. Either way a resume has to re-supply the instructions, which
 *     is why the sidecar carries the text and the transport that produced it — see
 *     `AgySessionSidecar`.
 *   - An `AGENTS.md` in the workspace WINS over an agent file's body (probed: with
 *     both present, the reply was the `AGENTS.md` instruction). So this module
 *     writes exactly one of them; writing both would silently discard the prompt
 *     the agent file was created for.
 *
 * Why a temp directory rather than the user's project or their global
 * `~/.gemini/config/`: discovery is real configuration. An agent file dropped in
 * the project would show up in the user's own `agy` sessions and in their IDE, and
 * one in the global config would show up in every project they open. A run's
 * instructions must not become a permanent part of someone's Antigravity install.
 *
 * The price is that the directory is a workspace folder for the life of the run,
 * so the agent can see and write there — which is also why it is created under the
 * system temp root, removed in a `finally`, and named after the run.
 */

import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Prefix of every directory this module creates, so cleanup can be recognised. */
const WORKSPACE_PREFIX = "pi-subagents-agy-";

/** Overridable so tests (and a locked-down `/tmp`) can choose the parent. */
export function agyWorkspaceRoot(): string {
	return process.env.PI_SUBAGENTS_AGY_WORKSPACE_ROOT?.trim() || tmpdir();
}

/**
 * How this run's instructions reach the CLI.
 *
 * `agent-file` is the default: a Custom Agent carries the body as its prompt and
 * its `tools:` as an enforced boundary, and the prompt is about a third of the
 * default agent's. `agents-md` is the fallback the schema path needs (`--agent`
 * withholds the CLI's `finish` tool, which is what enforces a schema) and the
 * retreat if the custom-agent surcharge is ever extended to print mode — set
 * `PI_SUBAGENTS_AGY_TRANSPORT=agents-md` for every run on a machine that needs it.
 */
export type AgyTransport = "agent-file" | "agents-md";

export function agyTransport(options: { schema?: boolean } = {}): AgyTransport {
	if (process.env.PI_SUBAGENTS_AGY_TRANSPORT?.trim().toLowerCase() === "agents-md") {
		return "agents-md";
	}
	// A schema is enforced through `finish`, and a Custom Agent is not offered it.
	return options.schema ? "agents-md" : "agent-file";
}

/**
 * The agent-file stem, which is also the `--agent` value.
 *
 * Derived from the run id so two concurrent runs cannot collide even when their
 * workspaces are scanned together, and lower-cased/dashed so it is a legal file
 * name the CLI's discovery will list.
 */
export function agyAgentName(runId: string): string {
	return `pi-${runId.toLowerCase().replace(/[^a-z0-9-]+/g, "-")}`;
}

/** A materialised workspace, and the directory `--add-dir` has to name. */
export interface AgyWorkspace {
	/** Passed to the CLI as `--add-dir`. */
	dir: string;
	/** Passed as `--agent` when the instructions became a Custom Agent. */
	agentName?: string;
	/**
	 * Hand the agent an instruction at its next model call.
	 *
	 * Writes the payload the `PreInvocation` hook prints; the hook CLAIMS it
	 * (`mv`), so one write reaching the CLI means exactly one injection. A second
	 * message written before the first is claimed replaces it, which is why the
	 * runner serialises: one in flight, the rest queued.
	 */
	writeSteer(message: string): void;
	/** Remove the directory. Safe to call twice, and safe on a partial write. */
	cleanup(): void;
}

/**
 * The `PreInvocation` hook script that delivers a pending steer.
 *
 * `PreInvocation` fires before every model call, which is the earliest moment a
 * running turn can be told anything — an instruction written while a tool is in
 * flight is therefore seen as soon as that tool finishes, which is exactly the
 * "interrupt after the current tool execution" contract `steer_subagent`
 * documents (probed: a `sleep 14` tool, a steer written 5 s in, and the model
 * obeyed it instead of its original next step).
 *
 * The payload is CLAIMED with `mv`, a rename, so it can be injected exactly once.
 * Without that the payload was re-injected before every subsequent model call and
 * the same answer came back three times over (probed) — a static `cat` cannot
 * distinguish "the model has not seen this yet" from "it has".
 *
 * The `else` branch is the normal case, not an error: most invocations have no
 * steer waiting, and the CLI needs a well-formed answer either way.
 */
const STEER_SCRIPT = `#!/bin/sh
# Inject the pending instruction at most once; print the no-op payload otherwise.
if mv pi-steer.json pi-steer.delivered.$$ 2>/dev/null; then
  cat pi-steer.delivered.$$
  rm -f pi-steer.delivered.$$
else
  printf '{"injectSteps":[]}'
fi
`;

/** How the hook is invoked. The hook's cwd is the folder holding hooks.json. */
const STEER_HOOK_COMMAND = "sh pi-steer.sh";

/**
 * The `hooks.json` a run is given: the steer channel.
 *
 * One handler, and no matcher — `PreInvocation` runs before every model call, which
 * is the earliest moment a running turn can be told anything.
 *
 * The command is POSIX shell (`sh`, `mv`, `cat`), which is where `agy`'s print mode
 * and this backend's test matrix live; a Windows install runs hooks with `cmd /c`
 * and would find neither, so on Windows steering is inert. That is stated in the
 * README rather than papered over. The tool policy does NOT depend on this: it is
 * the agent file's `tools:` frontmatter, or — on the `agents-md` transport — text in
 * that run's `AGENTS.md`. Both are platform-neutral.
 */
function hooksJson(): string {
	return JSON.stringify(
		{
			"pi-subagents-steer": {
				PreInvocation: [
					{ type: "command", command: STEER_HOOK_COMMAND, timeout: 5 },
				],
			},
		},
		null,
		2,
	);
}

/** The `injectSteps` payload that carries a steer to the next model call. */
function steerPayload(message: string): string {
	return JSON.stringify({
		injectSteps: [{ systemMessage: { systemMessage: message } }],
	});
}

/**
 * The Custom Agent file: frontmatter the CLI enforces, body as the prompt.
 *
 * `tools:` is the point of this transport. An empty list is written as `tools: []`
 * rather than omitted, because omitted means "the CLI's own default" (read-mostly,
 * no shell) while `[]` means what pi's `tools: none` means: nothing but the
 * always-registered `manage_task`.
 */
function agentMarkdown(args: {
	name: string;
	description: string;
	tools: readonly string[];
	prompt: string;
}): string {
	const tools = args.tools.length
		? ["tools:", ...args.tools.map((tool) => `  - ${tool}`)]
		: ["tools: []"];
	return [
		"---",
		`name: ${args.name}`,
		`description: ${JSON.stringify(args.description)}`,
		// Both are probed values from the report this transport follows: a main agent
		// that is not itself offered as a subagent.
		"mainAgent: true",
		"subagent: false",
		...tools,
		"---",
		args.prompt.trim(),
		"",
	].join("\n");
}

/**
 * Materialise a run's workspace.
 *
 * `systemPrompt` omitted means nothing to write — the run has no instructions to
 * carry (a sidecar from before the prompt was recorded). Everything else is always
 * written: the steer channel is per-invocation, so a continuation that dropped it
 * would lose steering.
 *
 * `agent` set means the instructions become a Custom Agent and the caller passes
 * the returned `agentName` as `--agent`; unset means they become `AGENTS.md`.
 * Exactly one is written, because `AGENTS.md` outranks an agent file's body.
 */
export function createAgyWorkspace(args: {
	/** Run id, used for the directory and the agent name so neither can collide. */
	runId: string;
	/** The run's instructions: an agent file's body, or the workspace's `AGENTS.md`. */
	systemPrompt?: string;
	/** The Custom Agent to write instead of `AGENTS.md`. */
	agent?: { tools: readonly string[]; description?: string };
}): AgyWorkspace {
	const dir = join(agyWorkspaceRoot(), `${WORKSPACE_PREFIX}${args.runId}`);
	const agentsDir = join(dir, ".agents");
	const cleanup = () => {
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			// A leftover temp directory is not a run failure; the OS reclaims it.
		}
	};

	let steerWrites = 0;
	const writeSteer = (message: string): void => {
		// Write-then-rename, because the hook's `mv` may land between the two system
		// calls of a plain `writeFileSync` — truncate-then-write is not atomic, and a
		// hook that read half a payload would hand the CLI invalid JSON.
		const target = join(agentsDir, "pi-steer.json");
		const staging = join(
			agentsDir,
			`.pi-steer.${process.pid}.${++steerWrites}.json`,
		);
		writeFileSync(staging, steerPayload(message), "utf-8");
		renameSync(staging, target);
	};

	try {
		mkdirSync(agentsDir, { recursive: true });

		writeFileSync(join(agentsDir, "pi-steer.sh"), STEER_SCRIPT, "utf-8");
		writeFileSync(join(agentsDir, "hooks.json"), hooksJson(), "utf-8");

		const agentName = args.agent ? agyAgentName(args.runId) : undefined;
		// Only name an agent that was actually written: `--agent` against a missing
		// file would be an argument error, and a run with no instructions has none.
		let written = false;
		if (args.systemPrompt !== undefined) {
			if (args.agent && agentName) {
				const agentFilesDir = join(dir, ".agents", "agents");
				mkdirSync(agentFilesDir, { recursive: true });
				writeFileSync(
					join(agentFilesDir, `${agentName}.md`),
					agentMarkdown({
						name: agentName,
						description: args.agent.description?.trim() || "pi subagent",
						tools: args.agent.tools,
						prompt: args.systemPrompt,
					}),
					"utf-8",
				);
				written = true;
			} else {
				// Exactly one of the two: a context file outranks an agent file's body.
				writeFileSync(join(dir, "AGENTS.md"), args.systemPrompt, "utf-8");
			}
		}

		return written
			? { dir, agentName, writeSteer, cleanup }
			: { dir, writeSteer, cleanup };
	} catch (error) {
		cleanup();
		throw error;
	}
}

/**
 * Whether a directory is one this module created.
 *
 * A run killed hard enough to skip its `finally` leaves its workspace behind. That
 * is accepted rather than swept: the OS reclaims `/tmp`, the directory is named so
 * a human can recognise it, and a startup sweep would have to guess how long a
 * sibling pi process's run might last before deciding it is garbage.
 */
export function isAgyWorkspaceDir(path: string): boolean {
	return path.startsWith(join(agyWorkspaceRoot(), WORKSPACE_PREFIX));
}
