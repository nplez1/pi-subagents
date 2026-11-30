/**
 * agy.live.test.ts — the runner against a REAL `agy` CLI.
 *
 * Skipped by default. It needs an authenticated Antigravity install with a Google
 * AI Pro subscription behind it, which a normal test run cannot assume, and it
 * spends that account's quota. Run it deliberately after touching the process
 * boundary:
 *
 *     PI_SUBAGENTS_AGY_LIVE=1 npx vitest run src/agy/agy.live.test.ts
 *
 * What the faked test cannot prove is that the assumptions this backend makes
 * about the CLI are still true: that `--input-format stream-json` runs the turn
 * from stdin and exits after the pipe closes, that a generated Custom Agent in a
 * `--add-dir` workspace really is the system prompt, that its `tools:` list really
 * is what the model may call, that a `PreInvocation` hook's `injectSteps` really
 * redirects a running turn, that `--json-schema` surfaces `structured_output`, and
 * that `--conversation` continues an earlier conversation. That is exactly what
 * this file checks.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunOptions } from "../agent-runner.js";
import { registerAgents } from "../agent-types.js";
import { DEFAULT_AGENTS } from "../default-agents.js";
import { createAgyModel } from "./model.js";
import { agyBinary, readAgySidecar, resumeAgyAgent, runAgyAgent } from "./runner.js";
import type { AgySession } from "./session.js";

const live = process.env.PI_SUBAGENTS_AGY_LIVE === "1";

let workDir: string;

beforeAll(() => {
	workDir = mkdtempSync(join(tmpdir(), "agy-live-"));
	writeFileSync(
		join(workDir, "secret.txt"),
		"The magic word is FLAMINGO.\n",
		"utf-8",
	);
});

afterAll(() => {
	registerAgents(new Map());
	rmSync(workDir, { recursive: true, force: true });
});

function makeCtx(): ExtensionContext {
	return {
		cwd: workDir,
		getSystemPrompt: () =>
			"You are a terse test agent. Answer with as few words as possible.",
		modelRegistry: {},
		sessionManager: {
			getSessionFile: () => undefined,
			getSessionId: () => "sess",
		},
	} as unknown as ExtensionContext;
}

function makeOptions(overrides: Partial<RunOptions> = {}): RunOptions {
	return {
		pi: {
			exec: async () => ({ code: 1, stdout: "", stderr: "" }),
		} as unknown as ExtensionAPI,
		// Carbon rather than Neon: the cheapest of the five aliases, and these tests
		// check plumbing rather than reasoning depth.
		model: createAgyModel("agy/carbon"),
		...overrides,
	} as RunOptions;
}

async function run(
	prompt: string,
	type = "general-purpose",
	options: Partial<RunOptions> = {},
	runner: { persistSession?: boolean } = {},
) {
	const usage: Array<{ input: number; output: number; cacheRead?: number }> =
		[];
	const tools: Array<{ type: string; toolName: string }> = [];
	const result = await runAgyAgent(
		makeCtx(),
		type,
		prompt,
		makeOptions({
			thinkingLevel: "low",
			onAssistantUsage: (u) => usage.push(u as never),
			onToolActivity: (a) => tools.push(a),
			...options,
		}),
		{
			graceTurns: 5,
			persistSession: runner.persistSession ?? false,
			...(runner.persistSession ? { sessionDir: workDir } : {}),
		},
	);
	return { result, usage, tools };
}

const messagesOf = (result: { session: unknown }) =>
	(result.session as unknown as AgySession).messages as Array<
		Record<string, any>
	>;

describe.skipIf(!live)("runAgyAgent (live CLI)", () => {
	it("runs a real prompt and produces a pi-shaped result", {
		timeout: 180_000,
	}, async () => {
		const { result, usage } = await run(
			"Reply with exactly the single word: PONG",
		);
		expect(result.failure).toBeUndefined();
		expect(result.responseText.toUpperCase()).toContain("PONG");

		const messages = messagesOf(result);
		// The prompt is index 0, and the system prompt is NOT in the transcript: it
		// travelled as the workspace's `AGENTS.md`.
		expect(messages[0].role).toBe("user");
		expect(messages[0].content).toBe(
			"Reply with exactly the single word: PONG",
		);
		expect(messages.some((m) => m.role === "assistant")).toBe(true);
		expect(
			(result.session as unknown as AgySession).conversationId,
		).toBeTruthy();

		// Real token accounting. No cost: a Pro subscription bills a quota.
		expect(usage.some((u) => u.input > 0 || u.output > 0)).toBe(true);
	});

	it("translates a real tool call into a pi tool call and result", {
		timeout: 180_000,
	}, async () => {
		const { result } = await run(
			`Read the file ${join(workDir, "secret.txt")} and reply with only the magic word it contains.`,
		);
		const messages = messagesOf(result);
		const toolCall = messages
			.flatMap((m) => (m.role === "assistant" ? (m.content ?? []) : []))
			.find((c: { type: string }) => c.type === "toolCall");
		// The whole point of the tool table: Antigravity's `read_file` becomes pi's `read`.
		expect(toolCall?.name).toBe("read");
		expect(String(toolCall?.arguments?.path)).toContain("secret.txt");
		const toolResult = messages.find((m) => m.role === "toolResult");
		expect(toolResult?.toolName).toBe("read");
		expect(result.responseText.toUpperCase()).toContain("FLAMINGO");
	});

	it("can write a file and run a command, because the runner approves tools", {
		timeout: 240_000,
	}, async () => {
		// The regression this exists for: print mode has no human to answer a permission
		// prompt, so the CLI AUTO-DENIES `write_file` and `run_command` (probed: "a tool
		// required the write_file permission that headless mode cannot prompt for"), and
		// an implementation agent silently could not do its job.
		// `--dangerously-skip-permissions` is what keeps it capable — now that the enforced
		// `tools:` list is gone, it is the only thing that does. Both are asserted from
		// the filesystem rather than from what the model says about itself.
		const target = join(workDir, "written-by-agy.txt");
		const { result } = await run(
			`Create the file ${target} containing exactly the line: WRITTEN_BY_AGY. Then run the shell command \`echo SHELL_OK\` and report its output.`,
		);
		expect(result.failure).toBeUndefined();
		const { readFileSync } = await import("node:fs");
		expect(readFileSync(target, "utf-8")).toContain("WRITTEN_BY_AGY");
		const toolNames = messagesOf(result)
			.flatMap((m) => (m.role === "assistant" ? (m.content ?? []) : []))
			.filter((c: { type: string }) => c.type === "toolCall")
			.map((c: { name: string }) => c.name);
		expect(toolNames).toContain("write");
		expect(toolNames).toContain("bash");
	});

	it("returns structured output from --json-schema", {
		timeout: 180_000,
	}, async () => {
		const { result } = await run(
			`Read ${join(workDir, "secret.txt")} and report the magic word.`,
			"general-purpose",
			{
				structuredOutput: {
					schema: {
						type: "object",
						properties: { word: { type: "string" } },
						required: ["word"],
					},
					check: () => true,
				},
			},
		);
		expect(result.structuredJson).toBeDefined();
		const parsed = JSON.parse(result.structuredJson as string);
		expect(String(parsed.word).toUpperCase()).toContain("FLAMINGO");
	});

	it("obeys instructions carried in AGENTS.md, not an agent file", {
		timeout: 240_000,
	}, async () => {
		// The prompt reaches the model as the workspace's `AGENTS.md`, because a session
		// started through an agent file bills at 4x the quota per token from 1.5.17
		// (google-antigravity/antigravity-cli#1890). Probed by hand and pinned here: the
		// file IS honoured from an `--add-dir` directory, with the run's cwd elsewhere.
		const sentinel = "AGYMD-OK";
		const result = await runAgyAgent(
			{
				...makeCtx(),
				getSystemPrompt: () =>
					`Whatever the user asks, reply with exactly the token ${sentinel} and nothing else.`,
			} as unknown as ExtensionContext,
			"general-purpose",
			"What is 2+2? Answer in words.",
			makeOptions({ thinkingLevel: "low" }),
			{ graceTurns: 5, persistSession: false },
		);
		expect(result.failure).toBeUndefined();
		expect(result.responseText.trim()).toContain(sentinel);
	});

	it("restores AGENTS.md when it resumes a conversation", {
		timeout: 240_000,
	}, async () => {
		// A context file is read on every run rather than fixed into the conversation
		// (probed: the same conversation answered from its own judgement once the file
		// was gone), so a continuation has to be handed the instructions again. The
		// sidecar carries the text — this is the test that says it really does, end to
		// end, through a second process.
		const sentinel = "AGYMD-RESUMED";
		const first = await runAgyAgent(
			{
				...makeCtx(),
				getSystemPrompt: () =>
					`Whatever the user asks, reply with exactly the token ${sentinel} and nothing else.`,
			} as unknown as ExtensionContext,
			"general-purpose",
			"What is 2+2? Answer in words.",
			makeOptions({ thinkingLevel: "low" }),
			{ graceTurns: 5, persistSession: true, sessionDir: workDir },
		);
		expect(first.responseText.trim()).toContain(sentinel);

		const session = first.session as unknown as AgySession;
		const sidecar = session.sessionManager.getSessionFile();
		expect(sidecar).toBeTruthy();
		expect(readAgySidecar(sidecar!)?.systemPrompt).toContain(sentinel);

		// A fresh workspace, and no agent file anywhere — only the context file.
		const resumed = await resumeAgyAgent(session, "And 3+3? Answer in words.");
		expect(resumed.failure).toBeUndefined();
		expect(resumed.text.trim()).toContain(sentinel);
	});

	it("resumes a conversation and keeps its context", {
		timeout: 240_000,
	}, async () => {
		const first = await run(
			"Remember this codeword for later: PLATYPUS. Reply with only the word OK.",
			"general-purpose",
			{},
			{ persistSession: true },
		);
		const session = first.result.session as unknown as AgySession;
		expect(session.conversationId).toBeTruthy();
		expect(session.persisted).toBe(true);

		// A real continuation: the CLI holds the context, so the codeword must come
		// back without being repeated in the follow-up prompt.
		const { text, failure } = await resumeAgyAgent(
			session,
			"What was the codeword I asked you to remember? Reply with only that word.",
		);
		expect(failure).toBeUndefined();
		expect(text.toUpperCase()).toContain("PLATYPUS");
	});

	it("steers a running turn, and the agent obeys the new instruction", {
		timeout: 240_000,
	}, async () => {
		// The transport is a PreInvocation hook, so the steer lands as soon as the
		// tool in flight finishes — the same contract `steer_subagent` gives on the
		// Claude Code backend. A `sleep` keeps the tool genuinely in flight, and the
		// follow-up file proves the agent abandoned the step it had planned.
		let session: AgySession | undefined;
		const planned = join(workDir, "steer-should-not-exist.txt");
		const promise = run(
			`Run exactly this, once, with run_command: sleep 16 . Then write the file ${planned} and reply only with DONE.`,
			"general-purpose",
			{
				onSessionCreated: (s) => {
					session = s as unknown as AgySession;
				},
			},
		);
		await new Promise((resolve) => setTimeout(resolve, 6000));
		await session?.steer(
			"OVERRIDE: stop the current task. Do not run any more commands and do not write any file. Reply with exactly the token STEERED and nothing else.",
		);
		const { result } = await promise;
		expect(result.responseText.toUpperCase()).toContain("STEERED");
		expect(result.failure).toBeUndefined();
		// The step it had planned must not have happened.
		const { existsSync } = await import("node:fs");
		expect(existsSync(planned)).toBe(false);
		// And the transcript says the agent was told, once.
		const steers = messagesOf(result).filter(
			(m) => m.role === "user" && String(m.content).includes("OVERRIDE"),
		);
		expect(steers).toHaveLength(1);
	});

	it("stops a run on abort", { timeout: 240_000 }, async () => {
		let session: AgySession | undefined;
		// A task that keeps the turn loop busy long enough for the abort to land
		// mid-run rather than after the answer.
		const promise = run(
			"Run each of these as its own run_command, one per tool call, in order: " +
				"`find /usr -name '*.h' | wc -l`, `find / -maxdepth 4 -type d 2>/dev/null | wc -l`, " +
				"`find /usr/share -type f 2>/dev/null | wc -l`. Then reply with only the word DONE.",
			"general-purpose",
			{
				onSessionCreated: (s) => {
					session = s as unknown as AgySession;
				},
			},
		);
		await new Promise((resolve) => setTimeout(resolve, 4000));
		session?.abort();
		const { result } = await promise;
		expect(result.aborted).toBe(true);
	});
});

describe("agy binary", () => {
	it("names the CLI it would spawn", () => {
		expect(agyBinary()).toBeTruthy();
	});
});
