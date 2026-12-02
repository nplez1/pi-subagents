/**
 * agy.test.ts — the Antigravity backend, end to end.
 *
 * The real CLI cannot be exercised here: it needs an authenticated Google AI Pro
 * subscription, and a paid login is not something a test may assume. So the
 * process boundary is faked — a generated `agy` script replays the real
 * `stream-json` shapes and honours the same stdin protocol — and everything inside
 * that boundary (argument construction, line parsing, step translation, tool
 * mapping, the generated workspace, usage accounting, run assembly) is the real
 * code.
 *
 * The recorded shapes come from probing `agy` 1.5.20 (see protocol.ts). Three of
 * them are easy to get wrong and each has a test: a turn that ends in a tool call
 * carries NO text, `result.usage` is CUMULATIVE for the conversation rather than
 * per turn, and the tool name on the wire (`read_file`) differs from the one the
 * session advertises (`view_file`).
 */

import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type RunOptions, resumeAgent, runAgent } from "../agent-runner.js";
import { registerAgents } from "../agent-types.js";
import { DEFAULT_AGENTS } from "../default-agents.js";
import {
	type ModelRegistry,
	resolveModel,
	resolvePinnedModel,
} from "../model-resolver.js";
import { checkModelScope, setScopeModelsEnabled } from "../model-scope.js";
import { readAgySetting, saveAgySetting } from "../settings.js";
import { agyLoadedInstructionFiles } from "./context-files.js";
import {
	AGY_MODEL_ALIAS_NAMES,
	agyEffortForThinkingLevel,
	agyModelFromSpec,
	createAgyModel,
	isAgyEnabled,
	isAgyModel,
	isAgyModelSpec,
	resolveAgyModel,
	setAgyEnabled,
} from "./model.js";
import { parseAgyStreamLine, stdinUserMessage } from "./protocol.js";
import {
	buildAgentsMd,
	buildAgyArgs,
	isAgySidecar,
	readAgySidecar,
	resumeAgyAgent,
	runAgyAgent,
} from "./runner.js";
import { AgySession, isAgySession } from "./session.js";
import {
	agyToolAllowList,
	mappedNamesAreBuiltins,
	translateToolCall,
	withoutAgyDisallowedTools,
} from "./tools.js";
import { AgyMessageTranslator } from "./translate.js";
import { toAgyDialect, withoutActiveAgentTag } from "./dialect.js";
import { agyTransport, createAgyWorkspace } from "./workspace.js";
import { withoutPiAgentDirInstructions } from "./context-files.js";

// ─── The fake CLI ────────────────────────────────────────────────────────────

/**
 * A stand-in for `agy`. Reads the `stream-json` prompt on stdin, writes the same
 * NDJSON envelope the CLI emits, and switches on `FAKE_AGY_SCENARIO`.
 *
 * Deliberately faithful on two points the runner depends on: nothing is emitted
 * until stdin reaches EOF (the real CLI runs the turn after the pipe closes), and
 * the counters on `result` are cumulative for the conversation.
 */
const FAKE_AGY_SOURCE = String.raw`#!/usr/bin/env node
const fs = require("node:fs");
const scenario = process.env.FAKE_AGY_SCENARIO || "basic";
const CONVERSATION = "11111111-2222-3333-4444-555555555555";
const write = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");

const argvFile = process.env.FAKE_AGY_ARGV_FILE;
if (argvFile) fs.writeFileSync(argvFile, JSON.stringify(process.argv.slice(2)));

// Snapshot the generated workspace, so a test can assert what the CLI would have
// discovered (the agent file, its tools list, the steer hook) rather than what a
// helper returns.
function snapshot(dir) {
  const out = {};
  const walk = (rel) => {
    for (const entry of fs.readdirSync(require("node:path").join(dir, rel), { withFileTypes: true })) {
      const next = rel ? rel + "/" + entry.name : entry.name;
      if (entry.isDirectory()) walk(next);
      else out[next] = fs.readFileSync(require("node:path").join(dir, next), "utf8");
    }
  };
  try { walk(""); } catch { return null; }
  return out;
}
const captureFile = process.env.FAKE_AGY_CAPTURE_FILE;
const addDirAt = process.argv.indexOf("--add-dir");
if (captureFile) {
  const snapshotOf = addDirAt > -1 ? snapshot(process.argv[addDirAt + 1]) : null;
  fs.writeFileSync(captureFile, JSON.stringify({
    argv: process.argv.slice(2),
    workspace: snapshotOf,
    // Proof the directory the runner promised is the one we were handed.
    addDir: addDirAt > -1 ? process.argv[addDirAt + 1] : null,
  }));
}

const init = (extra) => write(Object.assign({
  event: "init",
  conversation_id: CONVERSATION,
  init: {
    cwd: process.cwd(),
    tools: ["read_file", "write_file", "edit_file", "run_command", "search_web", "finish"],
    permission_mode: "always-proceed",
  },
}, extra || {}));

const step = (payload) => write({ event: "step_update", step_update: Object.assign({ conversation_id: CONVERSATION }, payload) });
const userStep = (index) => step({ step_index: index, state: "DONE", step_type: "user_input" });
const text = (index, delta, state, usage) => step(Object.assign({
  step_index: index, state: state || "ACTIVE", step_type: "agent_response", text_delta: delta,
}, usage ? { usage } : {}));
const silentTurn = (index, usage) => step({ step_index: index, state: "DONE", step_type: "agent_response", usage });
const toolActive = (index, name, parameters) => step({ step_index: index, state: "ACTIVE", step_type: "tool", tool_name: name, tool_info: { name, parameters } });
const toolDone = (index, name, parameters, output) => step({ step_index: index, state: "DONE", step_type: "tool", tool_name: name, duration_seconds: 0.17, tool_info: { name, parameters, output } });
const toolFailed = (index, name, parameters, message) => step({ step_index: index, state: "ERROR", step_type: "tool", tool_name: name, duration_seconds: 0.17, tool_info: { name, parameters, error: { type: "TOOL_ERROR", message } } });
const result = (extra) => write(Object.assign({
  event: "result",
  result: {
    conversation_id: CONVERSATION, status: "SUCCESS", response: "done\n",
    duration_seconds: 3.2, num_turns: 1,
    usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 },
  },
}, extra || {}));

let input = "";
process.stdin.setEncoding("utf-8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  if (scenario === "crash") {
    process.stderr.write("Print mode: not authenticated\nboom: no such flag\n");
    process.exit(3);
  }
  if (scenario === "silent") process.exit(0);

  init();

  if (scenario === "basic") {
    userStep(0);
    text(1, "Hello ", "ACTIVE");
    text(1, "there", "ACTIVE");
    text(1, "\n", "DONE", { input_tokens: 10, output_tokens: 4, thinking_tokens: 1, cache_read_tokens: 2, total_tokens: 14 });
    result({ result: { conversation_id: CONVERSATION, status: "SUCCESS", response: "Hello there\n", num_turns: 1, usage: { input_tokens: 10, output_tokens: 4, cache_read_tokens: 2 } } });
    return;
  }

  if (scenario === "tools") {
    userStep(0);
    // The turn that DECIDES on a tool carries no text at all.
    silentTurn(1, { input_tokens: 100, output_tokens: 20, thinking_tokens: 5, cache_read_tokens: 0 });
    toolActive(2, "read_file", { Path: "/tmp/x/one.txt" });
    toolDone(2, "read_file", { Path: "/tmp/x/one.txt" }, "2 lines, 12 bytes");
    silentTurn(3, { input_tokens: 200, output_tokens: 30, thinking_tokens: 5, cache_read_tokens: 50 });
    toolActive(4, "run_command", { CommandLine: "echo hi" });
    toolFailed(4, "run_command", { CommandLine: "echo hi" }, "command not found");
    text(5, "done", "ACTIVE");
    text(5, "\n", "DONE", { input_tokens: 300, output_tokens: 40, thinking_tokens: 5, cache_read_tokens: 70 });
    result({ result: { conversation_id: CONVERSATION, status: "SUCCESS", response: "done\n", num_turns: 1, usage: { input_tokens: 600, output_tokens: 90 } } });
    return;
  }

  if (scenario === "error") {
    userStep(0);
    text(1, "partial", "DONE", { input_tokens: 10, output_tokens: 2 });
    result({ result: { conversation_id: "", status: "ERROR", response: "", error: "model gemini-4-neon is not recognized", num_turns: 0, finished_reason: "error" } });
    return;
  }

  if (scenario === "canceled") {
    userStep(0);
    result({ result: { conversation_id: CONVERSATION, status: "CANCELED", response: "", num_turns: 0 } });
    return;
  }

  if (scenario === "structured") {
    userStep(0);
    text(1, "{\"count\":2}", "DONE", { input_tokens: 10, output_tokens: 5 });
    result({ result: { conversation_id: CONVERSATION, status: "SUCCESS", response: "{\"count\":2}\n", num_turns: 1, structured_output: { count: 2 } } });
    return;
  }

  if (scenario === "turns") {
    userStep(0);
    // Three completed turns, each with its own usage and its own tool call. The
    // gaps are deliberate: they model a real CLI's pipe timing, so a turn-cap
    // decision can land between turns instead of racing a synchronous burst that
    // all arrives before anything could act on it.
    let i = 0;
    const nextTurn = () => {
      if (i === 3) {
        text(7, "finished", "DONE", { input_tokens: 100, output_tokens: 10 });
        result({ result: { conversation_id: CONVERSATION, status: "SUCCESS", response: "finished\n", num_turns: 1 } });
        return;
      }
      const index = 1 + i * 2;
      silentTurn(index, { input_tokens: 100, output_tokens: 10 });
      toolActive(index + 1, "run_command", { CommandLine: "echo " + i });
      toolDone(index + 1, "run_command", { CommandLine: "echo " + i }, "ok");
      i++;
      setTimeout(nextTurn, 40);
    };
    nextTurn();
    return;
  }

  if (scenario === "steer") {
    // Models the shape the runner depends on: a turn in flight, a steer written
    // into the workspace, and the hook CLAIMING it (the rm) before handing it to
    // the model as a system message. Without the claim the payload would be
    // re-injected before every later model call.
    userStep(0);
    silentTurn(1, { input_tokens: 100, output_tokens: 10 });
    toolActive(2, "run_command", { CommandLine: "sleep 30" });
    const workspace = addDirAt > -1 ? process.argv[addDirAt + 1] : null;
    const payload = workspace ? require("node:path").join(workspace, ".agents", "pi-steer.json") : null;
    const started = Date.now();
    const poll = () => {
      const taken = payload && fs.existsSync(payload) ? fs.readFileSync(payload, "utf8") : null;
      if (!taken) {
        if (Date.now() - started > 4000) {
          toolDone(2, "run_command", { CommandLine: "sleep 30" }, "done");
          text(3, "unsteered answer", "DONE", { input_tokens: 1, output_tokens: 1 });
          result({ result: { conversation_id: CONVERSATION, status: "SUCCESS", response: "unsteered answer\n", num_turns: 1 } });
          return;
        }
        setTimeout(poll, 20);
        return;
      }
      fs.rmSync(payload, { force: true });
      toolDone(2, "run_command", { CommandLine: "sleep 30" }, "done");
      step({ step_index: 3, state: "DONE", step_type: "system_message", duration_seconds: 0.0001 });
      text(4, "STEERED", "DONE", { input_tokens: 1, output_tokens: 1 });
      result({ result: { conversation_id: CONVERSATION, status: "SUCCESS", response: "STEERED\n", num_turns: 1 } });
    };
    poll();
    return;
  }

  if (scenario === "hang") return; // never answers: the runner's watchdog has to fire
  if (scenario === "resume") {
    userStep(3);
    text(4, "resumed answer", "DONE", { input_tokens: 12, output_tokens: 3 });
    result({ result: { conversation_id: CONVERSATION, status: "SUCCESS", response: "resumed answer\n", num_turns: 2 } });
    return;
  }

  result();
});
`;

let workDir: string;
let fakeBin: string;
let argvFile: string;
let captureFile: string;

beforeAll(() => {
	workDir = mkdtempSync(join(tmpdir(), "agy-test-"));
	fakeBin = join(workDir, "agy");
	writeFileSync(fakeBin, FAKE_AGY_SOURCE, "utf-8");
	chmodSync(fakeBin, 0o755);
	process.env.PI_SUBAGENTS_AGY_BIN = fakeBin;
	// Keep every generated workspace under the test's own directory, so a leak is
	// visible and the real /tmp is not littered.
	process.env.PI_SUBAGENTS_AGY_WORKSPACE_ROOT = join(workDir, "ws");
	// A developer's shell must not decide the transport these tests assert on.
	delete process.env.PI_SUBAGENTS_AGY_TRANSPORT;
	argvFile = join(workDir, "argv.json");
	captureFile = join(workDir, "capture.json");
});

afterAll(() => {
	delete process.env.PI_SUBAGENTS_AGY_BIN;
	delete process.env.PI_SUBAGENTS_AGY_WORKSPACE_ROOT;
	delete process.env.FAKE_AGY_SCENARIO;
	rmSync(workDir, { recursive: true, force: true });
});

beforeEach(() => {
	for (const file of [argvFile, captureFile]) {
		if (existsSync(file)) rmSync(file, { force: true });
	}
});

// ─── Harness ─────────────────────────────────────────────────────────────────

function makeCtx(cwd: string): ExtensionContext {
	return {
		cwd,
		getSystemPrompt: () => "PARENT SYSTEM PROMPT",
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
		model: createAgyModel("agy/neon"),
		...overrides,
	} as RunOptions;
}

async function run(
	scenario: string,
	options: Partial<RunOptions> = {},
	extra: {
		persistSession?: boolean;
		maxTurns?: number;
		graceTurns?: number;
		model?: string;
		thinking?: string;
	} = {},
) {
	process.env.FAKE_AGY_SCENARIO = scenario;
	const usage: Array<{ input: number; output: number; cacheRead?: number }> =
		[];
	const tools: Array<{ type: string; toolName: string }> = [];
	const turns: number[] = [];
	const result = await runAgyAgent(
		makeCtx(workDir),
		"general-purpose",
		"do the thing",
		makeOptions({
			...(extra.model ? { model: createAgyModel(extra.model) } : {}),
			...(extra.thinking
				? { thinkingLevel: extra.thinking as RunOptions["thinkingLevel"] }
				: {}),
			onAssistantUsage: (u) => usage.push(u as never),
			onToolActivity: (a) => tools.push(a),
			onTurnEnd: (t) => turns.push(t),
			...options,
		}),
		{
			graceTurns: extra.graceTurns ?? 5,
			persistSession: extra.persistSession ?? false,
			...(extra.maxTurns !== undefined ? { maxTurns: extra.maxTurns } : {}),
			...(extra.persistSession ? { sessionDir: workDir } : {}),
		},
	);
	return { result, usage, tools, turns };
}

const messagesOf = (result: { session: unknown }) =>
	(result.session as unknown as AgySession).messages as Array<
		Record<string, any>
	>;

const readCapture = () =>
	JSON.parse(readFileSync(captureFile, "utf-8")) as {
		argv: string[];
		workspace: Record<string, string> | null;
		addDir: string | null;
	};

// ─── Model specs ─────────────────────────────────────────────────────────────

describe("agy/* model specs", () => {
	it("recognizes only a non-empty agy/ prefix", () => {
		expect(isAgyModelSpec("agy/neon")).toBe(true);
		expect(isAgyModelSpec("agy/sonnet-high")).toBe(true);
		expect(isAgyModelSpec("agy/")).toBe(false);
		expect(isAgyModelSpec("google/gemini-4-neon")).toBe(false);
		expect(isAgyModelSpec("claude/opus")).toBe(false);
		expect(isAgyModelSpec(undefined)).toBe(false);
	});

	it("offers Neon, Carbon, Hydrogen, Opus and Sonnet in the picker", () => {
		expect(AGY_MODEL_ALIAS_NAMES).toEqual([
			"neon",
			"carbon",
			"hydrogen",
			"opus",
			"sonnet",
		]);
	});

	it("resolves the five aliases to the CLI's family ids", () => {
		// The CLI accepts a FAMILY id plus `--effort`, and a fully-qualified id on its
		// own — never both.
		expect(resolveAgyModel("neon")).toEqual({ model: "gemini-4-neon" });
		expect(resolveAgyModel("carbon")).toEqual({ model: "gemini-4-carbon" });
		expect(resolveAgyModel("hydrogen")).toEqual({ model: "gemini-4-hydrogen" });
		expect(resolveAgyModel("opus")).toEqual({ model: "claude-opus-5-5" });
		expect(resolveAgyModel("sonnet")).toEqual({ model: "claude-sonnet-5-5" });
	});

	it("folds pi's thinking scale onto the CLI's, at both ends", () => {
		// The CLI has no `minimal` and no model has `max`; dropping either would run
		// the agent at the CLI's default and make the frontmatter a lie.
		expect(agyEffortForThinkingLevel("minimal")).toBe("low");
		expect(agyEffortForThinkingLevel("low")).toBe("low");
		expect(agyEffortForThinkingLevel("medium")).toBe("medium");
		expect(agyEffortForThinkingLevel("high")).toBe("high");
		expect(agyEffortForThinkingLevel("xhigh")).toBe("xhigh");
		expect(agyEffortForThinkingLevel("max")).toBe("xhigh");
		expect(agyEffortForThinkingLevel(undefined)).toBeUndefined();
	});

	it("clamps an effort the family does not have, downward only", () => {
		// Carbon/Opus/Sonnet top out at `high`; Neon and Hydrogen reach `xhigh`.
		expect(resolveAgyModel("neon", "xhigh")).toEqual({
			model: "gemini-4-neon",
			effort: "xhigh",
		});
		expect(resolveAgyModel("carbon", "xhigh")).toEqual({
			model: "gemini-4-carbon",
			effort: "high",
		});
		expect(resolveAgyModel("opus", "max")).toEqual({
			model: "claude-opus-5-5",
			effort: "high",
		});
		expect(resolveAgyModel("sonnet", "low")).toEqual({
			model: "claude-sonnet-5-5",
			effort: "low",
		});
	});

	it("lets a spec name its own rung, and then passes no separate --effort", () => {
		// `--model gemini-4-neon-high --effort high` is a conflict the CLI refuses; the
		// rung baked into the id wins, which is also the more specific request.
		expect(resolveAgyModel("neon-high", "low")).toEqual({
			model: "gemini-4-neon-high",
		});
		expect(resolveAgyModel("neon-max", "low")).toEqual({
			model: "gemini-4-neon-xhigh",
		});
		expect(resolveAgyModel("carbon-xhigh", undefined)).toEqual({
			model: "gemini-4-carbon-high",
		});
	});

	it("passes an unknown spec through, because a table of ids would go stale", () => {
		expect(resolveAgyModel("gemini-4-argon-medium")).toEqual({
			model: "gemini-4-argon-medium",
		});
		expect(resolveAgyModel("gemini-4-argon-medium", "high")).toEqual({
			model: "gemini-4-argon-medium",
			effort: "high",
		});
		// A typo'd rung falls through to the CLI's own "not a known model" error
		// rather than being invented here.
		expect(resolveAgyModel("neon-turbo")).toEqual({ model: "neon-turbo" });
	});

	it("resolves without consulting the registry, and survives the pinned path", () => {
		const registry: ModelRegistry = {
			getAvailable: () => [],
			getAll: () => [],
			find: () => undefined,
		};
		const model = resolveModel("agy/neon", registry);
		expect(typeof model).not.toBe("string");
		expect(model.provider).toBe("agy");
		expect(model.id).toBe("neon");
		expect(isAgyModel(model)).toBe(true);

		const pinned = resolvePinnedModel("agy/opus", registry);
		expect(typeof pinned).not.toBe("string");
		expect(pinned.id).toBe("opus");
	});

	it("rebuilds the synthetic model from a sidecar spec", () => {
		expect(isAgyModel(agyModelFromSpec("hydrogen"))).toBe(true);
	});

	it("yields to a registry that defines a provider named agy", () => {
		// A user can name their own provider `agy`; that is an ordinary pi provider,
		// not this backend, and must resolve through the registry.
		const registry: ModelRegistry = {
			getAvailable: () => [
				{ provider: "agy", id: "custom-model", name: "Custom" },
			],
			getAll: () => [{ provider: "agy", id: "custom-model", name: "Custom" }],
			find: (provider, id) =>
				provider === "agy" && id === "custom-model"
					? { provider, id, name: "Custom", api: "x", baseUrl: "" }
					: undefined,
		};
		const model = resolveModel("agy/custom-model", registry);
		expect(typeof model).not.toBe("string");
		expect(isAgyModel(model)).toBe(false);
	});
});

// ─── Scope and the machine switch ─────────────────────────────────────────────

describe("the agy backend gate", () => {
	// `readBackendSetting` reads the machine's real `~/.pi/agent/subagents.json`, and
	// a file beats `setAgyEnabled()` by design — correct behaviour, bad fixture. An
	// empty home makes these assertions mean the same thing on every machine: here
	// the file has carried `"agy"` since the backend was switched on fleet-wide.
	const developerHome = process.env.HOME;
	const developerAgentDir = process.env.PI_CODING_AGENT_DIR;
	beforeEach(() => {
		process.env.HOME = mkdtempSync(join(workDir, "home-"));
		// `getAgentDir()` reads this before `homedir()`, so leaving it set would let an
		// inherited shell defeat the isolation below.
		delete process.env.PI_CODING_AGENT_DIR;
	});
	afterEach(() => {
		if (developerHome === undefined) delete process.env.HOME;
		else process.env.HOME = developerHome;
		if (developerAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = developerAgentDir;
	});

	it("passes the model-scope gate, wildcard and exact entries alike", () => {
		// `enabledModels` can never list an agy/* entry, so applying the allowlist as
		// written would reject every Antigravity spawn.
		const model = createAgyModel("agy/neon");
		const verdict = checkModelScope({
			model,
			cwd: workDir,
			modelRegistry: {} as never,
			callerSupplied: true,
			agentLabel: "Agent",
			modelInput: "agy/neon",
		});
		expect(verdict.kind).toBe("ok");

		setScopeModelsEnabled(true);
		try {
			// No enabledModels entry at all: the caller-supplied choice is out of scope.
			const denied = checkModelScope({
				model,
				cwd: workDir,
				modelRegistry: {} as never,
				callerSupplied: true,
				agentLabel: "Agent",
				modelInput: "agy/neon",
			});
			expect(denied.kind).toBe("error");
		} finally {
			setScopeModelsEnabled(false);
		}
	});

	it("defaults to enabled, and the file decides", () => {
		expect(isAgyEnabled(workDir)).toBe(true);
		expect(readAgySetting(workDir)).toBeUndefined();

		const projectDir = mkdtempSync(join(workDir, "proj-"));
		saveAgySetting(false, projectDir);
		expect(readAgySetting(projectDir)).toBe(false);
		expect(isAgyEnabled(projectDir)).toBe(false);

		saveAgySetting(undefined, projectDir);
		expect(readAgySetting(projectDir)).toBeUndefined();
		expect(isAgyEnabled(projectDir)).toBe(true);
	});

	it("refuses a resolved model object when the switch is off", async () => {
		// An RPC caller forwarding an already-resolved model never goes through
		// `resolveModel`, so gating only resolution would leave this route open.
		setAgyEnabled(false);
		try {
			await expect(
				runAgent({} as never, "Explore", "hello", {
					model: createAgyModel("agy/opus"),
				} as RunOptions),
			).rejects.toThrow(/Antigravity backend is disabled/);
		} finally {
			setAgyEnabled(undefined);
		}
	});

	it("refuses to continue a live session when the switch is off", async () => {
		const live = new AgySession({
			messages: [],
			model: createAgyModel("agy/opus"),
			cwd: workDir,
		});
		setAgyEnabled(false);
		try {
			await expect(
				resumeAgent(live as never, "hello", { type: "general-purpose" }),
			).rejects.toThrow(/Antigravity backend is disabled/);
		} finally {
			setAgyEnabled(undefined);
		}
	});

	it("refuses a resume file that is not one of its sidecars", async () => {
		const path = join(workDir, "not-a-sidecar.json");
		writeFileSync(path, '{"type":"pi-session"}', "utf-8");
		await expect(
			runAgent({} as never, "Explore", "hello", {
				model: createAgyModel("agy/neon"),
				resumeSessionFile: path,
			} as RunOptions),
		).rejects.toThrow(/not an Antigravity sidecar/);
	});
});

// ─── Protocol ────────────────────────────────────────────────────────────────

describe("the agy stream protocol", () => {
	it("parses envelopes and ignores anything that is not one", () => {
		const event = parseAgyStreamLine(
			'{"event":"init","conversation_id":"c1","init":{"cwd":"/x"}}',
		);
		expect(event?.event).toBe("init");
		// A banner on stdout, a blank line and a JSON array must not take the run down.
		expect(
			parseAgyStreamLine("Print mode: authenticated as someone"),
		).toBeUndefined();
		expect(parseAgyStreamLine("   ")).toBeUndefined();
		expect(parseAgyStreamLine("[1,2,3]")).toBeUndefined();
		// An object with no `event` is not an envelope, whatever else it carries.
		expect(parseAgyStreamLine('{"type":"result"}')).toBeUndefined();
	});

	it("writes the one input event the CLI accepts", () => {
		const line = stdinUserMessage('say "hi"\n');
		expect(JSON.parse(line)).toEqual({
			event: "user",
			message: { content: 'say "hi"\n' },
		});
		expect(line.endsWith("\n")).toBe(true);
	});
});

// ─── Tool mapping and policy ─────────────────────────────────────────────────

describe("Antigravity tool calls", () => {
	it("restates the four file/shell tools as pi's", () => {
		expect(translateToolCall("read_file", { Path: "/a/b.txt" })).toMatchObject({
			name: "read",
			arguments: { path: "/a/b.txt" },
			mapped: true,
		});
		expect(translateToolCall("write_file", { Path: "/a/b.txt" })).toMatchObject(
			{
				name: "write",
				arguments: { path: "/a/b.txt" },
			},
		);
		expect(translateToolCall("edit_file", { Path: "/a/b.txt" })).toMatchObject({
			name: "edit",
		});
		expect(
			translateToolCall("run_command", { CommandLine: "ls -la" }),
		).toMatchObject({
			name: "bash",
			arguments: { command: "ls -la" },
		});
	});

	it("accepts both spellings the session and the step stream use", () => {
		// `init.tools` advertises `view_file`/`write_to_file`; the step stream reports
		// `read_file`/`write_file`. A row mapped under only one of them would render as
		// an unknown tool half the time.
		expect(translateToolCall("view_file", { Path: "/x" }).name).toBe("read");
		expect(translateToolCall("write_to_file", { Path: "/x" }).name).toBe(
			"write",
		);
		expect(translateToolCall("replace_file_content", { Path: "/x" }).name).toBe(
			"edit",
		);
		expect(
			translateToolCall("multi_replace_file_content", { Path: "/x" }).name,
		).toBe("edit");
	});

	it("keeps every other argument, because the wire only sends a summary", () => {
		// Dropping what this table does not recognize would discard the only
		// description of the call there is.
		const translated = translateToolCall("run_command", {
			CommandLine: "ls",
			WaitMsBeforeAsync: 1000,
			toolSummary: "list files",
		});
		expect(translated.arguments).toEqual({
			command: "ls",
			WaitMsBeforeAsync: 1000,
			toolSummary: "list files",
		});
	});

	it("leaves a tool with no pi counterpart under its own name", () => {
		const translated = translateToolCall("search_web", { query: "x" });
		expect(translated.name).toBe("search_web");
		expect(translated.mapped).toBe(false);
	});

	it("only ever maps to real pi built-ins", () => {
		expect(mappedNamesAreBuiltins()).toBe(true);
	});

	it("grants exactly the components a declared pi tool needs", () => {
		// `read` alone buys the reader and nothing that writes.
		expect(agyToolAllowList(["read"])).toEqual(["read_file"]);
		// `ls` has no Antigravity component of its own — `list_dir` is a deprecated
		// no-op stub — so it buys the shell.
		expect(agyToolAllowList(["read", "ls"])).toEqual([
			"read_file",
			"run_command",
		]);
		// The three search/list built-ins collapse onto the one component that can do
		// the work, without duplicating it.
		expect(agyToolAllowList(["grep", "find", "ls"])).toEqual(["run_command"]);
	});

	it("grants the full working set to an agent that never narrowed its tools", () => {
		// An omitted `tools:` parses to every built-in. The CLI's OWN default for a
		// Custom Agent has no run_command/write_file/edit_file, so this list has to be
		// declared — otherwise a general-purpose agent could not write a file.
		for (const declared of [
			undefined,
			["read", "write", "edit", "bash", "grep", "find", "ls"],
		]) {
			const allowed = agyToolAllowList(declared);
			expect(allowed).toEqual(
				expect.arrayContaining([
					"read_file",
					"write_file",
					"edit_file",
					"run_command",
				]),
			);
		}
		expect(agyToolAllowList(["read"], { wildcard: true })).toContain(
			"run_command",
		);
	});

	it("grants nothing for tools: none", () => {
		// `tools: []` in the agent file, which the CLI honours as "only the
		// always-registered components".
		expect(agyToolAllowList([])).toEqual([]);
	});

	it("removes an explicit disallowed_tools entry from the allow list", () => {
		expect(
			withoutAgyDisallowedTools(
				["read_file", "edit_file", "run_command"],
				["edit"],
			),
		).toEqual(["read_file", "run_command"]);
		// Naming the Antigravity tool directly works too.
		expect(
			withoutAgyDisallowedTools(["read_file", "run_command"], ["run_command"]),
		).toEqual(["read_file"]);
		// A deny for something the agent never had changes nothing.
		expect(withoutAgyDisallowedTools(["read_file"], ["bash"])).toEqual([
			"read_file",
		]);
	});
});

// ─── Argument construction ───────────────────────────────────────────────────

describe("agy argument construction", () => {
	it("selects the family and the effort the thinking level asks for", () => {
		const argv = buildAgyArgs({ modelSpec: "neon", thinkingLevel: "high" });
		expect(argv[argv.indexOf("--model") + 1]).toBe("gemini-4-neon");
		expect(argv[argv.indexOf("--effort") + 1]).toBe("high");
		expect(argv).toContain("--dangerously-skip-permissions");
		expect(argv[argv.indexOf("--output-format") + 1]).toBe("stream-json");
		expect(argv[argv.indexOf("--input-format") + 1]).toBe("stream-json");
		// The prompt travels on stdin; a `-p` prompt is dropped in this mode.
		expect(argv.some((flag) => flag === "-p" || flag === "--print")).toBe(
			false,
		);
	});

	it("omits --effort when nothing asked for one, and when the spec names its own", () => {
		expect(buildAgyArgs({ modelSpec: "neon" })).not.toContain("--effort");
		const baked = buildAgyArgs({
			modelSpec: "neon-high",
			thinkingLevel: "low",
		});
		expect(baked).not.toContain("--effort");
		expect(baked[baked.indexOf("--model") + 1]).toBe("gemini-4-neon-high");
	});

	it("passes --agent only when the instructions became a Custom Agent", () => {
		// The transport decides the argv: a Custom Agent run names its agent file, and
		// a structured-output run must not (a Custom Agent is never offered the
		// `finish` tool that enforces a schema).
		const withAgent = buildAgyArgs({
			modelSpec: "neon",
			workspaceDir: "/tmp/ws",
			agentName: "pi-run-1",
		});
		expect(withAgent[withAgent.indexOf("--agent") + 1]).toBe("pi-run-1");
		expect(withAgent[withAgent.indexOf("--add-dir") + 1]).toBe("/tmp/ws");

		const fresh = buildAgyArgs({
			modelSpec: "neon",
			workspaceDir: "/tmp/ws",
			jsonSchema: '{"type":"object"}',
		});
		expect(fresh).not.toContain("--agent");
		expect(fresh[fresh.indexOf("--add-dir") + 1]).toBe("/tmp/ws");
		expect(fresh[fresh.indexOf("--json-schema") + 1]).toBe('{"type":"object"}');
		expect(fresh).not.toContain("--conversation");

		const resumed = buildAgyArgs({
			modelSpec: "neon",
			workspaceDir: "/tmp/ws",
			agentName: "pi-run-1",
			conversationId: "c1",
		});
		expect(resumed[resumed.indexOf("--conversation") + 1]).toBe("c1");
		expect(resumed[resumed.indexOf("--agent") + 1]).toBe("pi-run-1");
	});
});

// ─── The generated workspace ────────────────────────────────────────────────

describe("the generated Antigravity workspace", () => {
	it("writes the instructions to AGENTS.md and creates no custom agent", () => {
		const workspace = createAgyWorkspace({
			runId: "run-1",
			systemPrompt: "You are a test agent.",
		});
		try {
			expect(readFileSync(join(workspace.dir, "AGENTS.md"), "utf-8")).toBe(
				"You are a test agent.",
			);
			// The point of the whole arrangement: nothing for agent discovery to find,
			// because this transport is the one a structured-output run needs.
			expect(existsSync(join(workspace.dir, ".agents", "agents"))).toBe(false);

			const hooks = JSON.parse(
				readFileSync(join(workspace.dir, ".agents", "hooks.json"), "utf-8"),
			) as Record<string, { PreInvocation?: Array<{ command: string }> }>;
			expect(Object.keys(hooks)).toEqual(["pi-subagents-steer"]);
			expect(hooks["pi-subagents-steer"].PreInvocation?.[0].command).toBe(
				"sh pi-steer.sh",
			);
			expect(existsSync(join(workspace.dir, ".agents", "pi-steer.sh"))).toBe(
				true,
			);
		} finally {
			workspace.cleanup();
		}
		expect(existsSync(workspace.dir)).toBe(false);
	});

	it("writes the instructions as a Custom Agent with the enforced tools list", () => {
		const workspace = createAgyWorkspace({
			runId: "run-3",
			systemPrompt: "You are a test agent.",
			agent: { tools: ["read_file", "run_command"], description: "probe" },
		});
		try {
			expect(workspace.agentName).toBe("pi-run-3");
			const body = readFileSync(
				join(workspace.dir, ".agents", "agents", "pi-run-3.md"),
				"utf-8",
			);
			expect(body.startsWith("---\nname: pi-run-3\n")).toBe(true);
			expect(body).toContain("mainAgent: true");
			expect(body).toContain("subagent: false");
			expect(body).toContain("tools:\n  - read_file\n  - run_command");
			expect(body.trimEnd().endsWith("You are a test agent.")).toBe(true);
			// Exactly one instruction carrier: an `AGENTS.md` would outrank the body.
			expect(existsSync(join(workspace.dir, "AGENTS.md"))).toBe(false);
		} finally {
			workspace.cleanup();
		}
	});

	it("writes tools: [] for an agent that may call nothing", () => {
		// Omitting the key would mean "the CLI's own default" (read-mostly, no shell);
		// `[]` is what pi's `tools: none` means.
		const workspace = createAgyWorkspace({
			runId: "run-4",
			systemPrompt: "no tools",
			agent: { tools: [] },
		});
		try {
			expect(
				readFileSync(
					join(workspace.dir, ".agents", "agents", "pi-run-4.md"),
					"utf-8",
				),
			).toContain("tools: []");
		} finally {
			workspace.cleanup();
		}
	});

	it("prefers the agent file, and yields to a schema or an explicit override", () => {
		const previous = process.env.PI_SUBAGENTS_AGY_TRANSPORT;
		try {
			delete process.env.PI_SUBAGENTS_AGY_TRANSPORT;
			expect(agyTransport()).toBe("agent-file");
			// A schema is enforced through `finish`, which a Custom Agent is not offered.
			expect(agyTransport({ schema: true })).toBe("agents-md");
			// The retreat, for a machine that measures the custom-agent surcharge.
			process.env.PI_SUBAGENTS_AGY_TRANSPORT = "agents-md";
			expect(agyTransport()).toBe("agents-md");
		} finally {
			if (previous === undefined) delete process.env.PI_SUBAGENTS_AGY_TRANSPORT;
			else process.env.PI_SUBAGENTS_AGY_TRANSPORT = previous;
		}
	});

	it("carries the tool policy as instructions, since the enforced list went with the agent file", () => {
		const restricted = buildAgentsMd("You are a test agent.", [
			"read_file",
			"run_command",
		]);
		expect(restricted).toContain("You are a test agent.");
		expect(restricted).toContain("## Tool policy");
		expect(restricted).toContain(
			"only these Antigravity components: read_file, run_command",
		);

		// `tools: none` can only be said, not enforced: the CLI would have had to be
		// handed an agent file to make it a boundary, and that costs 4x.
		const none = buildAgentsMd("You are a test agent.", []);
		expect(none).toContain("no Antigravity components available");
	});

	it("keeps the steer channel even when a run carries no instructions", () => {
		// A resume of a sidecar that carried no prompt writes no AGENTS.md, but a
		// steer has to reach a continuation too — so the hook is always there.
		const workspace = createAgyWorkspace({ runId: "run-2" });
		try {
			expect(existsSync(join(workspace.dir, "AGENTS.md"))).toBe(false);
			const hooks = JSON.parse(
				readFileSync(join(workspace.dir, ".agents", "hooks.json"), "utf-8"),
			) as Record<string, unknown>;
			expect(Object.keys(hooks)).toEqual(["pi-subagents-steer"]);
			expect(existsSync(join(workspace.dir, ".agents", "agents"))).toBe(false);
		} finally {
			workspace.cleanup();
		}
	});
});

// ─── The prompt dialect ─────────────────────────────────────────────────────

describe("rewriting an agent's text into the CLI's dialect", () => {
	// Trimmed from the shipped Explore body: the shapes below are the ones that
	// actually reached the CLI, not invented ones.
	const exploreLike = `# CRITICAL: READ-ONLY MODE - NO FILE MODIFICATIONS
Your role is EXCLUSIVELY to search and analyze existing code. You do NOT have access to file editing tools.

# Tool Usage
- Use the find tool for file pattern matching (NOT the bash find command)
- Use the grep tool for content search (NOT bash grep/rg command)
- Use the read tool for reading files (NOT bash cat/head/tail)
- Use Bash ONLY for read-only operations

# Search in one codemode script, not a series of calls
Applies when you have a \`codemode\` tool. Claude Code exposes one only under its experimental Code
Mode (\`REPL\`), which is off by default.

- **Two in a row is the trigger.** Batch the sweep into one script.

# Output
- Use absolute file paths in all references
`;

	it("drops a sandbox section, heading and all", () => {
		const out = toAgyDialect(exploreLike);
		expect(out).not.toContain("codemode");
		expect(out).not.toContain("Claude Code");
		expect(out).not.toContain("REPL");
		// A heading with its body deleted would be an instruction with no content.
		expect(out).not.toContain("# Search in one codemode script");
	});

	it("drops a codemode list item but keeps the section around it", () => {
		// The case inside the shipped Plan body: `# Tool Usage` holds both the
		// read-only rules (which apply) and the codemode sweep (which cannot).
		const planLike = `# Tool Usage
- Use Bash ONLY for read-only operations
- Batch a sweep into one \`codemode\` script (only when that tool is present: the Claude Code
  backend has none unless its experimental Code Mode is on, so combine the sweep).
- Never run a program through bash: no \`python3 -c\`, no \`node -e\`, no
  \`jq\`/\`sed\`/\`awk\` pipeline standing in for logic. That is a \`codemode\` script.

# Output Format
- Use absolute file paths
`;
		const out = toAgyDialect(planLike);
		expect(out).toContain("# Tool Usage");
		expect(out).toContain("Use run_command ONLY for read-only operations");
		expect(out).toContain("# Output Format");
		// The item and its wrapped continuation both go.
		expect(out).not.toContain("codemode");
		expect(out).not.toContain("Claude Code");
		expect(out).not.toContain("this tool is present");
		expect(out).not.toContain("program through bash");
		// The word can ride on a continuation line; the whole item has to go.
		expect(out).not.toContain("standing in for logic");
	});

	it("leaves prose about another harness alone", () => {
		// A shipped agent's instructions happen to be about Claude Code plugins. An
		// earlier version dropped any block mentioning it and zeroed that agent's whole
		// body — an author's subject matter is not ours to rewrite.
		const designer = `# Role
You review Claude Code plugins for correctness.\n\n# Method
Read the manifest.`;
		const out = toAgyDialect(designer);
		expect(out).toContain("You review Claude Code plugins");
		expect(out).toContain("# Method");
	});

	it("names the components this CLI actually exposes", () => {
		const out = toAgyDialect(exploreLike);
		expect(out).toContain("Use run_command for content search");
		expect(out).toContain("Use run_command for file pattern matching");
		expect(out).toContain("Use read_file for reading files");
		expect(out).not.toContain("the grep tool");
		expect(out).not.toContain("the read tool");
	});

	it("turns the read-only claim into an instruction it can keep", () => {
		// `tools:` is no longer enforced, so the CLI always has write_file and the
		// claim above would be false. The instruction is what actually survives.
		expect(toAgyDialect("You do NOT have access to file editing tools.")).toBe(
			"You do not create, modify, delete, move or copy files.",
		);
	});

	it("keeps what still applies, and is idempotent", () => {
		const out = toAgyDialect(exploreLike);
		expect(out).toContain("# CRITICAL: READ-ONLY MODE");
		expect(out).toContain("# Tool Usage");
		expect(out).toContain("# Output");
		expect(out).toContain("Use absolute file paths");
		expect(toAgyDialect(out)).toBe(out);
	});

	it("strips the marker from the assembled prompt, not from the agent text", () => {
		const assembled = `<active_agent name="Explore"/>\n\n# Role\nReview.`;
		expect(withoutActiveAgentTag(assembled)).toBe("# Role\nReview.");
		// Append mode puts the marker AFTER the inherited prefix, so a start-anchored
		// strip left it mid-prompt — found by capturing a real prompt.
		const appended = `# Inherited\nRules here.\n\n<active_agent name="general-purpose"/>\n\n# Environment\ncwd`;
		expect(withoutActiveAgentTag(appended)).toBe(
			"# Inherited\nRules here.\n\n# Environment\ncwd",
		);
		// Nothing to strip, nothing changed.
		expect(withoutActiveAgentTag("# Role\nReview.")).toBe("# Role\nReview.");
	});
});

// ─── pi's own directives ────────────────────────────────────────────────────

describe("keeping pi's own directive files out of an agy prompt", () => {
	it("drops pi's agent-dir file and keeps the project's", () => {
		const prompt = `<project_context>
Project-specific instructions and guidelines:

<project_instructions path="/home/u/.pi/agent/AGENTS.md">
# User Directives
Use the Agent tool; get_subagent_result waits.
</project_instructions>

<project_instructions path="/repo/AGENTS.md">
Repo rules.
</project_instructions>
</project_context>`;
		const out = withoutPiAgentDirInstructions(prompt, "/home/u/.pi/agent");
		// Addressed to pi's tools, which this child does not have.
		expect(out).not.toContain("User Directives");
		expect(out).not.toContain("get_subagent_result");
		// The project's own words stay: the CLI reads what it discovers, and the rest
		// is still the project talking.
		expect(out).toContain("Repo rules.");
	});

	it("removes the wrapper once nothing is left in it", () => {		const prompt = `<project_context>
Project-specific instructions and guidelines:

<project_instructions path="/home/u/.pi/agent/AGENTS.md">
# User Directives
</project_instructions>
</project_context>
`;
		expect(
			withoutPiAgentDirInstructions(prompt, "/home/u/.pi/agent").trim(),
		).toBe("");
	});

	it("still matches when the directive file is a symlink into a repo", () => {
		// The real setup on this machine: ~/.pi/agent/AGENTS.md is a symlink into a
		// dotfiles repo, so `realpath` reports a path nowhere near the agent dir. A
		// comparison that resolves only one side silently strips nothing.
		const root = mkdtempSync(join(tmpdir(), "agy-agentdir-"));
		const repo = mkdtempSync(join(tmpdir(), "agy-dotfiles-"));
		try {
			writeFileSync(join(repo, "AGENTS.md"), "# User Directives\npi rules\n");
			mkdirSync(join(root, "agent"), { recursive: true });
			symlinkSync(join(repo, "AGENTS.md"), join(root, "agent", "AGENTS.md"));
			const prompt = `<project_context>\nProject-specific instructions and guidelines:\n\n<project_instructions path="${join(root, "agent", "AGENTS.md")}">\n# User Directives\npi rules\n</project_instructions>\n</project_context>`;
			expect(
				withoutPiAgentDirInstructions(prompt, join(root, "agent")).trim(),
			).toBe("");
		} finally {
			rmSync(root, { recursive: true, force: true });
			rmSync(repo, { recursive: true, force: true });
		}
	});
});

// ─── Translation ─────────────────────────────────────────────────────────────
describe("Antigravity event translation", () => {
	function translator() {
		const usage: Array<{ input: number; output: number; cacheRead?: number }> =
			[];
		const turns: number[] = [];
		const texts: string[] = [];
		const tools: string[] = [];
		const t = new AgyMessageTranslator(createAgyModel("agy/neon"), {
			onAssistantUsage: (u) => usage.push(u as never),
			onTurnEnd: (count) => turns.push(count),
			onTextDelta: (delta) => texts.push(delta),
			onToolActivity: (a) => tools.push(`${a.type}:${a.toolName}`),
		});
		return { t, usage, turns, texts, tools };
	}

	it("streams text into one assistant message per step", () => {
		const { t, texts, usage, turns } = translator();
		t.handle({
			event: "step_update",
			step_update: {
				step_index: 1,
				state: "ACTIVE",
				step_type: "agent_response",
				text_delta: "Hel",
			},
		});
		t.handle({
			event: "step_update",
			step_update: {
				step_index: 1,
				state: "ACTIVE",
				step_type: "agent_response",
				text_delta: "lo",
			},
		});
		t.handle({
			event: "step_update",
			step_update: {
				step_index: 1,
				state: "DONE",
				step_type: "agent_response",
				usage: { input_tokens: 7, output_tokens: 2 },
			},
		});
		t.finish();

		expect(t.messages).toHaveLength(1);
		expect((t.messages[0] as { content: unknown[] }).content).toEqual([
			{ type: "text", text: "Hello" },
		]);
		expect(texts).toEqual(["Hel", "lo"]);
		expect(usage).toEqual([
			{ input: 7, output: 2, cacheWrite: 0, cacheRead: 0 },
		]);
		expect(turns).toEqual([1]);
	});

	it("attaches a tool call to the textless turn that decided on it", () => {
		// The real shape: a turn with no text at all, then its tool steps. Finalizing
		// on the `agent_response` step would drop both the call and its tokens.
		const { t, tools, usage, turns } = translator();
		t.handle({
			event: "step_update",
			step_update: {
				step_index: 1,
				state: "DONE",
				step_type: "agent_response",
				usage: { input_tokens: 100, output_tokens: 20 },
			},
		});
		t.handle({
			event: "step_update",
			step_update: {
				step_index: 2,
				state: "ACTIVE",
				step_type: "tool",
				tool_name: "read_file",
				tool_info: { name: "read_file", parameters: { Path: "/x/one.txt" } },
			},
		});
		t.handle({
			event: "step_update",
			step_update: {
				step_index: 2,
				state: "DONE",
				step_type: "tool",
				tool_name: "read_file",
				duration_seconds: 0.2,
				tool_info: {
					name: "read_file",
					parameters: { Path: "/x/one.txt" },
					output: "2 lines, 12 bytes",
				},
			},
		});
		t.finish();

		expect(t.messages).toHaveLength(2);
		const assistant = t.messages[0] as { content: any[]; stopReason: string };
		expect(assistant.stopReason).toBe("toolUse");
		expect(assistant.content[0]).toMatchObject({
			type: "toolCall",
			name: "read",
			arguments: { path: "/x/one.txt" },
		});
		const toolResult = t.messages[1] as Record<string, any>;
		expect(toolResult.role).toBe("toolResult");
		expect(toolResult.toolName).toBe("read");
		expect(toolResult.isError).toBe(false);
		expect(toolResult.content).toEqual([
			{ type: "text", text: "2 lines, 12 bytes" },
		]);
		// The turn counted once, with the tokens it actually spent.
		expect(turns).toEqual([1]);
		expect(usage).toEqual([
			{ input: 100, output: 20, cacheWrite: 0, cacheRead: 0 },
		]);
		expect(tools).toEqual(["start:read", "end:read"]);
	});

	it("marks a failed tool and reports its message", () => {
		const { t } = translator();
		t.handle({
			event: "step_update",
			step_update: {
				step_index: 1,
				state: "DONE",
				step_type: "agent_response",
			},
		});
		t.handle({
			event: "step_update",
			step_update: {
				step_index: 2,
				state: "ACTIVE",
				step_type: "tool",
				tool_name: "run_command",
				tool_info: { name: "run_command", parameters: { CommandLine: "nope" } },
			},
		});
		t.handle({
			event: "step_update",
			step_update: {
				step_index: 2,
				state: "ERROR",
				step_type: "tool",
				tool_name: "run_command",
				tool_info: {
					name: "run_command",
					parameters: { CommandLine: "nope" },
					error: { type: "TOOL_ERROR", message: "command not found" },
				},
			},
		});
		t.finish();
		const toolResult = t.messages[1] as Record<string, any>;
		expect(toolResult.isError).toBe(true);
		expect(toolResult.content).toEqual([
			{ type: "text", text: "command not found" },
		]);
	});

	it("drops a turn that produced nothing, and does not count it", () => {
		// A hook-only or checkpoint turn leaves an empty assistant message; counting it
		// would inflate the number `max_turns` is enforced against.
		const { t, turns } = translator();
		t.handle({
			event: "step_update",
			step_update: {
				step_index: 1,
				state: "DONE",
				step_type: "agent_response",
			},
		});
		t.finish();
		expect(t.messages).toHaveLength(0);
		expect(turns).toEqual([]);
	});

	it("ignores bookkeeping steps and events it has never heard of", () => {
		const { t } = translator();
		for (const step_type of [
			"user_input",
			"checkpoint",
			"system_message",
			"future_step",
		]) {
			expect(
				t.handle({
					event: "step_update",
					step_update: { step_index: 1, state: "DONE", step_type },
				}),
			).toBe(false);
		}
		expect(t.handle({ event: "future_event", payload: 1 })).toBe(false);
		expect(t.messages).toHaveLength(0);
	});

	it("falls back to the last assistant text when the result carries none", () => {
		const { t } = translator();
		t.handle({
			event: "step_update",
			step_update: {
				step_index: 1,
				state: "DONE",
				step_type: "agent_response",
				text_delta: "the answer",
			},
		});
		t.finish();
		expect(t.responseText()).toBe("the answer");
	});
});

// ─── End to end through the runner ──────────────────────────────────────────

describe("running a subagent on the agy CLI", () => {
	it("assembles a text run", async () => {
		const { result, usage, turns } = await run("basic");
		expect(result.failure).toBeUndefined();
		expect(result.aborted).toBe(false);
		expect(result.steered).toBe(false);
		expect(result.responseText).toBe("Hello there");
		expect(turns).toEqual([1]);
		expect(usage).toEqual([
			{ input: 10, output: 4, cacheWrite: 0, cacheRead: 2 },
		]);
		expect(isAgySession(result.session)).toBe(true);
		const messages = messagesOf(result);
		// The prompt is index 0, exactly as on the pi path — `output-file.ts` starts
		// writing at index 1 on that assumption.
		expect(messages[0].role).toBe("user");
		expect(messages[0].content).toBe("do the thing");
		expect((result.session as unknown as AgySession).conversationId).toBe(
			"11111111-2222-3333-4444-555555555555",
		);
	});

	it("does not double count the cumulative result usage", async () => {
		// `result.usage` is the whole conversation's total, not this turn's. Adding it
		// would double every figure in the widget.
		const { usage } = await run("basic");
		const total = usage.reduce((sum, u) => sum + u.input + u.output, 0);
		expect(total).toBe(14);
	});

	it("renders the tool calls it was given, and skips the ones that failed", async () => {
		const { result, tools } = await run("tools");
		const messages = messagesOf(result);
		const toolResults = messages.filter((m) => m.role === "toolResult");
		expect(toolResults).toHaveLength(2);
		expect(toolResults[0].toolName).toBe("read");
		expect(toolResults[0].isError).toBe(false);
		expect(toolResults[1].toolName).toBe("bash");
		expect(toolResults[1].isError).toBe(true);
		expect(tools).toEqual([
			{ type: "start", toolName: "read" },
			{ type: "end", toolName: "read" },
			{ type: "start", toolName: "bash" },
			{ type: "end", toolName: "bash" },
		]);
	});

	it("passes the model, the effort and the instructions as a Custom Agent", async () => {
		process.env.FAKE_AGY_ARGV_FILE = argvFile;
		process.env.FAKE_AGY_CAPTURE_FILE = captureFile;
		try {
			await run("basic", {}, { model: "agy/carbon", thinking: "xhigh" });
			const capture = readCapture();
			expect(capture.argv[capture.argv.indexOf("--model") + 1]).toBe(
				"gemini-4-carbon",
			);
			// Carbon has no xhigh; asking for one would be a usage error.
			expect(capture.argv[capture.argv.indexOf("--effort") + 1]).toBe("high");
			expect(capture.addDir).toContain("pi-subagents-agy-");
			// The instructions really reach the CLI, as the body of the run's agent file —
			// and the name the argv carries is the file in this workspace.
			const agentName = capture.argv[capture.argv.indexOf("--agent") + 1];
			expect(agentName).toMatch(/^pi-/);
			expect(capture.workspace?.[`.agents/agents/${agentName}.md`]).toContain(
				"PARENT SYSTEM PROMPT",
			);
			// Exactly one instruction carrier: an `AGENTS.md` would outrank the body.
			expect(capture.workspace?.["AGENTS.md"]).toBeUndefined();
		} finally {
			delete process.env.FAKE_AGY_ARGV_FILE;
			delete process.env.FAKE_AGY_CAPTURE_FILE;
		}
	});

	it("enforces a read-only agent's declaration as its Custom Agent's `tools:`", async () => {
		process.env.FAKE_AGY_CAPTURE_FILE = captureFile;
		const generalPurpose = DEFAULT_AGENTS.get("general-purpose");
		expect(generalPurpose).toBeTruthy();
		// A read-only probe agent: `read` alone must cost it write, edit and shell, or
		// `tools:` would mean nothing on this backend.
		registerAgents(
			new Map([
				[
					"read-only-probe",
					{
						...generalPurpose!,
						name: "read-only-probe",
						description: "probe",
						builtinToolNames: ["read"],
					},
				],
			]),
		);
		try {
			await runAgyAgent(
				makeCtx(workDir),
				"read-only-probe",
				"do the thing",
				makeOptions(),
				{
					graceTurns: 5,
					persistSession: false,
				},
			);
			const capture = readCapture();
			const agentName = capture.argv[capture.argv.indexOf("--agent") + 1];
			expect(agentName).toMatch(/^pi-/);
			const agentFile =
				capture.workspace?.[`.agents/agents/${agentName}.md`] ?? "";
			// `tools:` is the boundary on this transport, so it has to name exactly what
			// the agent declared: `read` alone must cost it write, edit and shell.
			expect(agentFile).toContain("tools:\n  - read_file");
			expect(agentFile).not.toContain("write_file");
			expect(agentFile).not.toContain("edit_file");
			expect(agentFile).not.toContain("run_command");
			expect(capture.workspace?.["AGENTS.md"]).toBeUndefined();
		} finally {
			delete process.env.FAKE_AGY_CAPTURE_FILE;
			registerAgents(new Map());
		}
	});

	it("sends no memory block, even for an agent that declares one", async () => {
		// pi's memory is a directory, a MEMORY.md index and a frontmatter format that
		// persist across pi sessions. A scripted `agy -p` call has none of that, so the
		// block would ask the child to maintain a system it cannot see.
		process.env.FAKE_AGY_CAPTURE_FILE = captureFile;
		const generalPurpose = DEFAULT_AGENTS.get("general-purpose");
		expect(generalPurpose).toBeTruthy();
		registerAgents(
			new Map([
				[
					"memo-probe",
					{
						...generalPurpose!,
						name: "memo-probe",
						description: "probe",
						memory: "project",
					},
				],
			]),
		);
		try {
			await runAgyAgent(
				makeCtx(workDir),
				"memo-probe",
				"do the thing",
				makeOptions(),
				{ graceTurns: 5, persistSession: false },
			);
			const agentsMd = readCapture().workspace?.["AGENTS.md"] ?? "";
			expect(agentsMd).not.toContain("Agent Memory");
			expect(agentsMd).not.toContain("MEMORY.md");
		} finally {
			delete process.env.FAKE_AGY_CAPTURE_FILE;
			registerAgents(new Map());
		}
	});

	it("cleans its workspace up once the run is over", async () => {
		process.env.FAKE_AGY_CAPTURE_FILE = captureFile;
		try {
			await run("basic");
			const capture = readCapture();
			expect(capture.addDir).toBeTruthy();
			// Removed in a `finally`, so a generated prompt never outlives its run.
			expect(existsSync(capture.addDir as string)).toBe(false);
		} finally {
			delete process.env.FAKE_AGY_CAPTURE_FILE;
		}
	});

	it("reports a non-SUCCESS status with the CLI's own message", async () => {
		const { result } = await run("error");
		expect(result.failure).toContain("not recognized");
	});

	it("reports a run the CLI cancelled", async () => {
		const { result } = await run("canceled");
		expect(result.failure).toContain("CANCELED");
	});

	it("returns structured output when a schema was asked for", async () => {
		// The fake answers the object regardless, so assert the two things the real
		// decision consists of: the schema really reaches the argv, and the instructions
		// still travel in the workspace (they used to be spliced into the user turn
		// because `--agent` and `--json-schema` could not compose).
		process.env.FAKE_AGY_CAPTURE_FILE = captureFile;
		try {
			const { result } = await run("structured", {
				structuredOutput: {
					schema: { type: "object", properties: { count: { type: "number" } } },
				} as never,
			});
			expect(result.structuredJson).toBe('{"count":2}');
			const capture = readCapture();
			expect(capture.argv[capture.argv.indexOf("--json-schema") + 1]).toContain(
				'"count"',
			);
			// The schema path must not also ship an agent file: `--agent` withholds the
			// `finish` tool that enforces the schema, so both together are broken by
			// construction rather than merely redundant.
			expect(capture.argv).not.toContain("--agent");
			expect(
				Object.keys(capture.workspace ?? {}).some((path) =>
					path.startsWith(".agents/agents/"),
				),
			).toBe(false);
			const agentsMd = capture.workspace?.["AGENTS.md"] ?? "";
			expect(agentsMd).toContain("## Tool policy");
			// A schema is enforced through the CLI's own `finish` tool, so a policy that
			// forbade every other tool would forbid the one call that ends the run.
			expect(agentsMd).toContain("`finish`");
		} finally {
			delete process.env.FAKE_AGY_CAPTURE_FILE;
		}
	});

	it("surfaces a CLI that cannot start", async () => {
		const previous = process.env.PI_SUBAGENTS_AGY_BIN;
		process.env.PI_SUBAGENTS_AGY_BIN = join(workDir, "definitely-not-here");
		try {
			const { result } = await run("basic");
			expect(result.failure).toContain("Could not run the agy CLI");
		} finally {
			process.env.PI_SUBAGENTS_AGY_BIN = previous;
		}
	});

	it("reports a CLI that exits without a result", async () => {
		const { result } = await run("crash");
		// Auth noise on stderr is filtered; the real error line is kept.
		expect(result.failure).toContain("boom: no such flag");
		expect(result.failure).not.toContain("Print mode:");
	});

	it("reports a CLI that exits cleanly but answers nothing", async () => {
		const { result } = await run("silent");
		expect(result.failure).toContain("without sending a result event");
	});

	it("steers a running turn through the workspace hook", async () => {
		// The fake models the CLI's side: it claims the payload, then emits the
		// `system_message` step the real hook produces. Everything between — the
		// session queue, the write, the acknowledgement, the transcript entry — is the
		// real code.
		let session: AgySession | undefined;
		const promise = run("steer", {
			onSessionCreated: (s) => {
				session = s as unknown as AgySession;
			},
		});
		// Steer while the tool is deliberately in flight.
		await new Promise((resolve) => setTimeout(resolve, 150));
		await session?.steer("stop and reply with STEERED");
		const { result } = await promise;
		expect(result.responseText).toBe("STEERED");
		expect(result.failure).toBeUndefined();
		// Recorded once the CLI took it, so the viewer shows what the agent was told.
		const steers = messagesOf(result).filter(
			(m) => m.role === "user" && String(m.content).includes("STEERED"),
		);
		expect(steers).toHaveLength(1);
	});

	it("queues a steer that arrives before the run can deliver one", async () => {
		const session = new AgySession({
			messages: [],
			model: createAgyModel("agy/neon"),
			cwd: workDir,
		});
		// Accepted, not refused: the manager has already told the caller it was taken.
		await expect(session.steer("go left")).resolves.toBeUndefined();
		const delivered: string[] = [];
		session.setHooks({ steer: (message) => delivered.push(message) });
		session.flushPendingSteers();
		expect(delivered).toEqual(["go left"]);
	});

	it("steers the agent to wrap up at max_turns, then stops it after the grace turns", async () => {
		// Soft phase: the cap asks the agent to finish rather than killing it.
		const soft = await run("turns", {}, { maxTurns: 2, graceTurns: 5 });
		expect(soft.result.steered).toBe(true);
		expect(soft.result.aborted).toBe(false);
		expect(soft.result.failure).toBeUndefined();

		// Hard phase: once the grace turns are spent, the run is stopped. `aborted`
		// rather than `failure` — no turn failed.
		const hard = await run("turns", {}, { maxTurns: 1, graceTurns: 0 });
		expect(hard.result.steered).toBe(true);
		expect(hard.result.aborted).toBe(true);
		expect(hard.result.failure).toBeUndefined();
	});
});

// ─── Persistence and resume ─────────────────────────────────────────────────

describe("Antigravity persistence", () => {
	it("writes a sidecar naming the CLI's conversation, and resumes by it", async () => {
		const { result } = await run("basic", {}, { persistSession: true });
		const session = result.session as unknown as AgySession;
		const sidecarPath = session.sessionManager.getSessionFile();
		expect(sidecarPath).toBeTruthy();
		expect(isAgySidecar(sidecarPath)).toBe(true);
		expect(readAgySidecar(sidecarPath as string)).toMatchObject({
			type: "pi-subagents:agy-session",
			agyConversationId: "11111111-2222-3333-4444-555555555555",
			model: "neon",
			transport: "agent-file",
		});

		// A continuation reuses the session, so the transcript stays one conversation.
		process.env.FAKE_AGY_SCENARIO = "resume";
		process.env.FAKE_AGY_CAPTURE_FILE = captureFile;
		try {
			const before = messagesOf(result).length;
			const continued = await resumeAgyAgent(session, "carry on");
			expect(continued.failure).toBeUndefined();
			expect(continued.text).toBe("resumed answer");
			const after = messagesOf(result);
			expect(after.length).toBeGreaterThan(before);
			expect(after[before].role).toBe("user");
			expect(after[before].content).toBe("carry on");

			const capture = readCapture();
			expect(capture.argv[capture.argv.indexOf("--conversation") + 1]).toBe(
				"11111111-2222-3333-4444-555555555555",
			);
			// The instructions and the transport travel in the sidecar, because the
			// workspace is rebuilt per process: a resume re-creates the same agent file and
			// names it, so the continuation keeps the same tools boundary.
			const resumedAgent = capture.argv[capture.argv.indexOf("--agent") + 1];
			expect(resumedAgent).toMatch(/^pi-/);
			// The exact list, not merely the key: a fallback to `AGY_DEFAULT_TOOLS` would
			// still contain "tools:" while widening the boundary.
			const resumedFile =
				capture.workspace?.[`.agents/agents/${resumedAgent}.md`] ?? "";
			expect(resumedFile).toContain("tools:\n  - read_file\n  - write_file");
			expect(capture.workspace?.["AGENTS.md"]).toBeUndefined();
			expect(capture.argv[capture.argv.indexOf("--model") + 1]).toBe(
				"gemini-4-neon",
			);
		} finally {
			delete process.env.FAKE_AGY_CAPTURE_FILE;
		}
	});

	it("reopening a sidecar continues THAT conversation", async () => {
		// The `@agent-<name>` path: a NEW run handed the old sidecar. Without the id
		// the CLI starts a different conversation and the sidecar write forgets the old
		// one — a silent data loss that no other test covered.
		const { result } = await run("basic", {}, { persistSession: true });
		const session = result.session as unknown as AgySession;
		const sidecarPath = session.sessionManager.getSessionFile() as string;
		const original = readAgySidecar(sidecarPath)?.agyConversationId;
		expect(original).toBe("11111111-2222-3333-4444-555555555555");
		process.env.FAKE_AGY_CAPTURE_FILE = captureFile;
		try {
			const reopened = await runAgyAgent(
				makeCtx(workDir),
				"general-purpose",
				"pick up where we left off",
				makeOptions(),
				{
					graceTurns: 5,
					persistSession: true,
					resumeSessionFile: sidecarPath,
				},
			);
			expect(reopened.failure).toBeUndefined();
			const capture = readCapture();
			expect(capture.argv[capture.argv.indexOf("--conversation") + 1]).toBe(
				original,
			);
			expect(readAgySidecar(sidecarPath)?.agyConversationId).toBe(original);
		} finally {
			delete process.env.FAKE_AGY_CAPTURE_FILE;
		}
	});

	it("keeps a restricted agent restricted across two resumes", async () => {
		// The boundary lives in the agent file, rebuilt per process, so a resume that
		// lost it would hand a read-only agent the default toolset mid-conversation.
		const generalPurpose = DEFAULT_AGENTS.get("general-purpose");
		expect(generalPurpose).toBeTruthy();
		registerAgents(
			new Map([
				[
					"read-only-probe",
					{
						...generalPurpose!,
						name: "read-only-probe",
						description: "probe",
						builtinToolNames: ["read"],
					},
				],
			]),
		);
		process.env.FAKE_AGY_CAPTURE_FILE = captureFile;
		const declaredTools = (): string[] => {
			const capture = readCapture();
			const name = capture.argv[capture.argv.indexOf("--agent") + 1];
			const body = capture.workspace?.[`.agents/agents/${name}.md`] ?? "";
			return body.split("\n").filter((line) => line.startsWith("  - "));
		};
		try {
			const first = await runAgyAgent(
				makeCtx(workDir),
				"read-only-probe",
				"read something",
				makeOptions(),
				{ graceTurns: 5, persistSession: true, sessionDir: workDir },
			);
			const session = first.session as unknown as AgySession;
			expect(declaredTools()).toEqual(["  - read_file"]);

			process.env.FAKE_AGY_SCENARIO = "resume";
			const second = await resumeAgyAgent(session, "carry on");
			expect(second.failure).toBeUndefined();
			expect(declaredTools()).toEqual(["  - read_file"]);

			const record = readAgySidecar(
				session.sessionManager.getSessionFile() as string,
			);
			expect(record?.transport).toBe("agent-file");
			expect(record?.tools).toEqual(["read_file"]);

			// A second continuation, this time from the live session's own copy.
			const third = await resumeAgyAgent(session, "and again");
			expect(third.failure).toBeUndefined();
			expect(declaredTools()).toEqual(["  - read_file"]);
		} finally {
			delete process.env.FAKE_AGY_CAPTURE_FILE;
			delete process.env.FAKE_AGY_SCENARIO;
			registerAgents(new Map());
		}
	});

	it("reopens a pre-transport sidecar on the current transport, with the current tools", async () => {
		// Old records carry the prompt but no transport, and the session a reopen builds
		// always carries one — so a record cannot pin a stale mechanism, and reopening
		// one can only ever apply the CURRENT agent definition. That is what makes it
		// safe against the surprising direction: a run resumed this way can be given
		// fewer tools than it had, never more than the agent declares today.
		const path = join(workDir, "old-sidecar.json");
		writeFileSync(
			path,
			JSON.stringify({
				type: "pi-subagents:agy-session",
				agyConversationId: "old-one",
				model: "neon",
				cwd: workDir,
				systemPrompt: "# Instructions\nstay read-only",
			}),
			"utf-8",
		);
		process.env.FAKE_AGY_CAPTURE_FILE = captureFile;
		try {
			const reopened = await runAgyAgent(
				makeCtx(workDir),
				"general-purpose",
				"pick up where we left off",
				makeOptions(),
				{ graceTurns: 5, persistSession: true, resumeSessionFile: path },
			);
			expect(reopened.failure).toBeUndefined();
			const capture = readCapture();
			const agentName = capture.argv[capture.argv.indexOf("--agent") + 1];
			expect(agentName).toMatch(/^pi-/);
			expect(
				capture.workspace?.[`.agents/agents/${agentName}.md`],
			).toContain("tools:\n  - read_file");
			expect(capture.workspace?.["AGENTS.md"]).toBeUndefined();
		} finally {
			delete process.env.FAKE_AGY_CAPTURE_FILE;
		}
	});

	it("honours PI_SUBAGENTS_AGY_TRANSPORT=agents-md on a resume too", async () => {
		// The override is a machine-level billing decision, so it has to hold for a
		// continuation as well as a spawn — otherwise a machine that opted out would
		// quietly opt back in on the second turn of every conversation.
		process.env.PI_SUBAGENTS_AGY_TRANSPORT = "agents-md";
		process.env.FAKE_AGY_CAPTURE_FILE = captureFile;
		try {
			const first = await runAgyAgent(
				makeCtx(workDir),
				"general-purpose",
				"do the thing",
				makeOptions(),
				{ graceTurns: 5, persistSession: true, sessionDir: workDir },
			);
			expect(readCapture().argv).not.toContain("--agent");

			process.env.FAKE_AGY_SCENARIO = "resume";
			const second = await resumeAgyAgent(
				first.session as unknown as AgySession,
				"carry on",
			);
			expect(second.failure).toBeUndefined();
			const capture = readCapture();
			expect(capture.argv).not.toContain("--agent");
			expect(capture.workspace?.["AGENTS.md"]).toContain("## Tool policy");
		} finally {
			delete process.env.PI_SUBAGENTS_AGY_TRANSPORT;
			delete process.env.FAKE_AGY_CAPTURE_FILE;
			delete process.env.FAKE_AGY_SCENARIO;
		}
	});

	it("reads a sidecar that outgrew the 64 KB probe", () => {
		// The sidecar now carries the run's instructions, so a preloaded skill can push
		// it past the probe. Parsing only the prefix failed on truncated JSON and lost
		// the resume with no error.
		const systemPrompt = `# Instructions\n${"a detail line\n".repeat(6000)}`;
		const payload = JSON.stringify({
			type: "pi-subagents:agy-session",
			agyConversationId: "big-one",
			model: "neon",
			cwd: workDir,
			systemPrompt,
		});
		expect(Buffer.byteLength(payload)).toBeGreaterThan(64 * 1024);
		const path = join(workDir, "big-sidecar.json");
		writeFileSync(path, payload, "utf-8");
		expect(readAgySidecar(path)?.agyConversationId).toBe("big-one");
		expect(readAgySidecar(path)?.systemPrompt).toBe(systemPrompt);
	});

	it("writes the sidecar a continuation was missing", async () => {
		// An aborted run writes none, so a resume is the first chance to record the
		// conversation; without it the next reopen has no id and starts over.
		const path = join(workDir, "never-written.json");
		const session = new AgySession({
			messages: [],
			model: createAgyModel("agy/neon"),
			cwd: workDir,
			sessionFile: path,
			conversationId: "11111111-2222-3333-4444-555555555555",
			systemPrompt: "# Instructions\nstay read-only",
			persisted: true,
		});
		expect(existsSync(path)).toBe(false);
		process.env.FAKE_AGY_SCENARIO = "resume";
		try {
			const continued = await resumeAgyAgent(session, "carry on");
			expect(continued.failure).toBeUndefined();
			expect(readAgySidecar(path)?.agyConversationId).toBe(
				"11111111-2222-3333-4444-555555555555",
			);
			// The instructions travel with it, so a later reopen restores them.
			expect(readAgySidecar(path)?.systemPrompt).toContain("stay read-only");
		} finally {
			rmSync(path, { force: true });
		}
	});

	it("refuses to resume a run that was never persisted", async () => {
		const { result } = await run("basic");
		const session = result.session as unknown as AgySession;
		expect(session.persisted).toBe(false);
		const continued = await resumeAgyAgent(session, "carry on");
		expect(continued.failure).toContain("not persisted");
	});

	it("refuses to resume a session with no conversation id", async () => {
		const session = new AgySession({
			messages: [],
			model: createAgyModel("agy/neon"),
			cwd: workDir,
			persisted: true,
		});
		const continued = await resumeAgyAgent(session, "carry on");
		expect(continued.failure).toContain("no conversation id");
	});
});

// ─── Instruction files ─────────────────────────────────────────────────────

describe("instruction-file discovery", () => {
	it("finds the files the CLI loads for a workspace, walking up to the repo root", () => {
		const root = mkdtempSync(join(workDir, "repo-"));
		const nested = join(root, "packages", "app");
		mkdirSync(join(root, ".git"));
		mkdirSync(nested, { recursive: true });
		writeFileSync(join(root, "AGENTS.md"), "root rules", "utf-8");
		writeFileSync(join(nested, "GEMINI.md"), "app rules", "utf-8");
		mkdirSync(join(nested, ".agents", "rules"), { recursive: true });
		writeFileSync(join(nested, ".agents", "rules", "lint.md"), "rule", "utf-8");
		// Everything from the workspace folder up to the repo root is read, which is
		// why an intermediate folder's file counts too...
		writeFileSync(
			join(root, "packages", "AGENTS.md"),
			"package rules",
			"utf-8",
		);
		// ...but the walk never descends into a SIBLING package.
		writeFileSync(join(root, "other-package-AGENTS.md"), "unrelated", "utf-8");

		const loaded = agyLoadedInstructionFiles(nested, join(root, "home"));
		const seen = [...loaded];
		expect(seen.some((path) => path.endsWith("packages/app/GEMINI.md"))).toBe(
			true,
		);
		expect(
			seen.some((path) => path.endsWith("packages/app/.agents/rules/lint.md")),
		).toBe(true);
		expect(seen.some((path) => path.endsWith("packages/AGENTS.md"))).toBe(true);
		expect(
			seen.some(
				(path) => path.endsWith("/AGENTS.md") && path.includes("repo-"),
			),
		).toBe(true);
		expect(seen.some((path) => path.endsWith("other-package-AGENTS.md"))).toBe(
			false,
		);
	});

	it("finds nothing when a workspace has no instruction files", () => {
		const empty = mkdtempSync(join(workDir, "empty-"));
		const loaded = agyLoadedInstructionFiles(empty, join(empty, "home"));
		// A home under the temp dir keeps the developer's own ~/.gemini out of it, and
		// the walk up from an empty temp dir has nothing to find either.
		expect(loaded.size).toBe(0);
	});
});
