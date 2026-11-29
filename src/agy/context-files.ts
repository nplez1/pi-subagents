/**
 * agy/context-files.ts — keep an Antigravity-backed child from reading the same
 * instruction file twice.
 *
 * An `append`-mode agent inherits the parent's rendered system prompt, and pi
 * renders every context file it loaded into that prompt as a
 * `<project_instructions path="…">` block. The `agy` CLI then does its own
 * discovery: `AGENTS.md`, `GEMINI.md` and `.agents/` rules from the working
 * directory up to the repository root, plus the same names under
 * `~/.gemini/config/`. Both harnesses read `AGENTS.md`, so the common setup — one
 * `AGENTS.md` shared by pi, Claude Code and Antigravity — reached the child twice.
 *
 * The CLI's copy is the one kept: it is loaded whatever this extension does, so
 * only the inherited copy can be dropped. Files the CLI does NOT load stay in the
 * inherited prompt, untouched.
 *
 * The walk follows `antigravity.google/docs/customization-discovery.md` and is
 * deliberately conservative in one direction: it returns what the CLI says it
 * loads and nothing more, so an unrecognised future file name simply is not
 * stripped (a duplicate) rather than being stripped and lost.
 */

import { existsSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

/**
 * The `<sub_agent_context>` an Antigravity-backed child gets in place of pi's,
 * which tells it to prefer pi tools (`read`, `edit`, `find`, `grep`) the CLI does
 * not have. What stays is what holds in either harness.
 *
 * "Use absolute file paths" is not politeness here: Antigravity's `read_file`
 * REJECTS a relative path outright (probed — "path is not absolute"), which makes
 * the instruction load-bearing rather than stylistic.
 */
export const AGY_BRIDGE = `<sub_agent_context>
You are operating as a sub-agent invoked to handle a specific task.
- Make independent tool calls in parallel: when you already know several files or searches you need, issue them all in one turn
- Use absolute file paths
- Do not use emojis
- Be concise but complete
</sub_agent_context>`;

/** Instruction file names the CLI loads bare, at every level it walks. */
const INSTRUCTION_NAMES = ["AGENTS.md", "GEMINI.md"];

/**
 * Customization roots the CLI reads at every level. `.agents` is the current
 * spelling; the others are documented aliases that still resolve.
 */
const CUSTOMIZATION_ROOTS = [".agents", ".agent", "_agents", "_agent"];

function canonical(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
}

/** Every `*.md` directly inside `dir`, one level deep — how modular rules load. */
function ruleFiles(dir: string): string[] {
	try {
		return readdirSync(dir, { withFileTypes: true })
			.filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
			.map((entry) => join(dir, entry.name));
	} catch {
		return [];
	}
}

/** Collect the instruction files one directory contributes. */
function collectAt(dir: string, into: string[]): void {
	for (const name of INSTRUCTION_NAMES) into.push(join(dir, name));
	for (const root of CUSTOMIZATION_ROOTS) {
		const customization = join(dir, root);
		for (const name of INSTRUCTION_NAMES) into.push(join(customization, name));
		into.push(...ruleFiles(join(customization, "rules")));
	}
}

/**
 * Canonical paths of every instruction file the `agy` CLI will load for a run in
 * `cwd`: the names above from `cwd` up to the repository root, then the same set
 * under `~/.gemini` and `~/.gemini/config`.
 *
 * The walk stops at the folder holding `.git`, which is the documented boundary —
 * it never descends into subdirectories, so a sibling package's `AGENTS.md` is not
 * in the set.
 */
export function agyLoadedInstructionFiles(
	cwd: string,
	home = homedir(),
): Set<string> {
	const candidates: string[] = [];
	let dir = resolve(cwd);
	for (;;) {
		collectAt(dir, candidates);
		if (existsSync(join(dir, ".git"))) break;
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	collectAt(join(home, ".gemini"), candidates);
	collectAt(join(home, ".gemini", "config"), candidates);

	const loaded = new Set<string>();
	for (const path of candidates) {
		if (existsSync(path)) loaded.add(canonical(path));
	}
	return loaded;
}
