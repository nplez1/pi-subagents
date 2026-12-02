import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setAgyEnabled } from "./agy/model.js";
import { setClaudeCodeEnabled } from "./claude-code/model.js";
import { resolveAgentInvocationConfig, workflowModelSpec } from "./invocation-config.js";
import { fullWorkflowToolDescription } from "./workflow/tool-description.js";
import type { AgentConfig } from "./types.js";

function cfg(over: Partial<AgentConfig> = {}): AgentConfig {
	return {
		name: "Explore",
		description: "explore",
		extensions: true,
		skills: true,
		systemPrompt: "",
		promptMode: "replace",
		...over,
	};
}

const filed = { sourcePath: "/tmp/Explore.md" };

describe("resolveAgentInvocationConfig model precedence", () => {
	it("lets a file pin outrank the caller and the configured default", () => {
		const result = resolveAgentInvocationConfig(
			cfg({ model: "pin/m", ...filed }),
			{ model: "caller/m" },
		);
		expect(result.modelInput).toBe("pin/m");
		expect(result.modelFromParams).toBe(false);
		expect(result.overridden?.model).toBe("caller/m");
	});

	it("lets the caller outrank a configured default", () => {
		const result = resolveAgentInvocationConfig(
			cfg({ defaultModel: "default/m", ...filed }),
			{ model: "caller/m" },
		);
		expect(result.modelInput).toBe("caller/m");
		expect(result.modelFromParams).toBe(true);
		expect(result.overridden?.model).toBeUndefined();
	});

	it("uses the configured default when the caller says nothing", () => {
		const result = resolveAgentInvocationConfig(cfg({ defaultModel: "default/m", ...filed }), {});
		expect(result.modelInput).toBe("default/m");
		expect(result.modelFromParams).toBe(false);
	});

	it("lets the configured default re-point a shipped embedded pin", () => {
		const result = resolveAgentInvocationConfig(
			cfg({ model: "shipped/m", isDefault: true }),
			{},
		);
		// Sanity: without a default the shipped pin still applies.
		expect(result.modelInput).toBe("shipped/m");

		const repointed = resolveAgentInvocationConfig(
			cfg({ model: "shipped/m", defaultModel: "default/m", isDefault: true }),
			{},
		);
		expect(repointed.modelInput).toBe("default/m");
	});

	it("lets a caller override a shipped embedded pin (only a file pin outranks the caller)", () => {
		const result = resolveAgentInvocationConfig(
			cfg({ model: "shipped/m", isDefault: true }),
			{ model: "caller/m" },
		);
		expect(result.modelInput).toBe("caller/m");
		expect(result.modelFromParams).toBe(true);
	});

	it("falls back to inherit when nothing names a model", () => {
		const result = resolveAgentInvocationConfig(cfg(), {});
		expect(result.modelInput).toBeUndefined();
		expect(result.modelFromParams).toBe(false);
	});
});

describe("resolveAgentInvocationConfig thinking precedence", () => {
	it("follows the same ladder as the model", () => {
		const pinned = resolveAgentInvocationConfig(
			cfg({ thinking: "low", defaultThinking: "high", ...filed }),
			{ thinking: "max" },
		);
		expect(pinned.thinking).toBe("low");
		expect(pinned.overridden?.thinking).toBe("max");

		const caller = resolveAgentInvocationConfig(
			cfg({ defaultThinking: "high", ...filed }),
			{ thinking: "max" },
		);
		expect(caller.thinking).toBe("max");

		const configured = resolveAgentInvocationConfig(cfg({ defaultThinking: "high", ...filed }), {});
		expect(configured.thinking).toBe("high");

		const shipped = resolveAgentInvocationConfig(cfg({ thinking: "low", isDefault: true }), {});
		expect(shipped.thinking).toBe("low");

		expect(resolveAgentInvocationConfig(cfg(), {}).thinking).toBeUndefined();
	});

	it("does not report a caller 'override' of a configured default", () => {
		const result = resolveAgentInvocationConfig(
			cfg({ defaultThinking: "high", ...filed }),
			{ thinking: "max" },
		);
		expect(result.overridden?.thinking).toBeUndefined();
	});
});

/**
 * The `agent()` `model` clause of the `SubagentWorkflow` description.
 *
 * The description is registered once per session, so this text is the only place
 * the model learns that a prefix addresses an external CLI at all. It shipped
 * naming `agy/*` unconditionally, which taught a machine with `"agy": false` to
 * reach for a backend that then refused the spawn — hence one test per switch.
 */
describe("workflowModelSpec", () => {
	const dir = () => mkdtempSync(join(tmpdir(), "wf-modelspec-"));
	// `setAgyEnabled()` is the session-only switch, and a settings file outranks it by
	// design — so a developer whose `~/.pi/agent/subagents.json` carries `"agy"` would
	// otherwise be asserting against their own machine rather than against the code.
	// `dir()` is a fresh project directory, so an empty home is all it takes.
	const developerHome = process.env.HOME;
	const developerAgentDir = process.env.PI_CODING_AGENT_DIR;
	beforeEach(() => {
		process.env.HOME = mkdtempSync(join(tmpdir(), "wf-home-"));
		// `getAgentDir()` reads this before `homedir()`, so an inherited shell could
		// otherwise still decide what these tests assert.
		delete process.env.PI_CODING_AGENT_DIR;
	});
	afterEach(() => {
		if (developerHome === undefined) delete process.env.HOME;
		else process.env.HOME = developerHome;
		if (developerAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = developerAgentDir;
	});

	it("offers only a provider model when both backends are off", () => {
		setAgyEnabled(false);
		setClaudeCodeEnabled(false);
		try {
			expect(workflowModelSpec(dir())).toBe('a provider model ("provider/modelId")');
		} finally {
			setAgyEnabled(undefined);
			setClaudeCodeEnabled(undefined);
		}
	});

	it("names no backend but still reads as one sentence", () => {
		// The clause is interpolated mid-sentence, so it must not carry its own
		// leading article or trailing punctuation that would double up.
		setAgyEnabled(false);
		setClaudeCodeEnabled(false);
		try {
			const clause = workflowModelSpec(dir());
			expect(clause).not.toMatch(/agy|claude/);
			expect(clause).not.toMatch(/[.;:]$/);
		} finally {
			setAgyEnabled(undefined);
			setClaudeCodeEnabled(undefined);
		}
	});

	it("advertises agy/* with its bare-name example when agy is on", () => {
		setAgyEnabled(undefined);
		setClaudeCodeEnabled(false);
		try {
			const clause = workflowModelSpec(dir());
			expect(clause).toContain("`agy/<");
			expect(clause).toContain('"have Neon review this" means `agy/neon`');
			expect(clause).not.toContain("claude");
		} finally {
			setAgyEnabled(undefined);
			setClaudeCodeEnabled(undefined);
		}
	});

	it("is the clause the workflow description actually interpolates", () => {
		// A rename on one side only would leave `{{modelSpec}}` verbatim in the
		// registered description — a brace-filled sentence, not a broken build.
		expect(fullWorkflowToolDescription).toContain("{{modelSpec}}");
		expect(workflowModelSpec(dir())).not.toContain("{{");
	});

	it("never names agy when only the Claude Code backend is on", () => {
		setAgyEnabled(false);
		setClaudeCodeEnabled(undefined);
		try {
			const clause = workflowModelSpec(dir());
			expect(clause).toContain("`claude/<");
			expect(clause).not.toContain("agy");
			// No bare-name form to illustrate, so the example must be absent.
			expect(clause).not.toContain("Neon");
		} finally {
			setAgyEnabled(undefined);
			setClaudeCodeEnabled(undefined);
		}
	});
});
