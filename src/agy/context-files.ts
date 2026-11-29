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
import { dirname, join, resolve, sep } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

/**
 * The bridge an Antigravity-backed child gets in place of pi's, which tells it to
 * prefer pi tools (`read`, `edit`, `find`, `grep`) the CLI does not have. What
 * stays is what holds in either harness. No identity line and no wrapper tag: the
 * agent is told what to do, never that it is a sub-agent.
 *
 * "Use absolute file paths" is not politeness here: Antigravity's `read_file`
 * REJECTS a relative path outright (probed — "path is not absolute"), which makes
 * the instruction load-bearing rather than stylistic.
 */
export const AGY_BRIDGE = `- Make independent tool calls in parallel: when you already know several files or searches you need, issue them all in one turn
- Use absolute file paths
- Do not use emojis
- Be concise but complete`;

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

/**
 * Drop pi's OWN directive files from an inherited prompt.
 *
 * `~/.pi/agent/AGENTS.md` is Pi configuration addressed to pi's tools —
 * `get_subagent_result`, `codemode`, its Bash timeout units, its model roles. An
 * `agy` child has none of those, so the text is noise at best; it is also a
 * description of another harness travelling to the provider's model, which is the
 * one thing this backend should not be doing (see the header of `dialect.ts`).
 *
 * This is not de-duplication: the CLI never loads pi's agent directory, so nothing
 * here is a second copy of something the child would otherwise read. Project files
 * are left alone — the CLI reads the ones it discovers itself, and an `AGENTS.md`
 * it does not discover is still the project's own words, not pi's.
 */
export function withoutPiAgentDirInstructions(
	prompt: string,
	agentDir = getAgentDir(),
): string {
	// Both forms of each path, because the common setup is a SYMLINK: on this
	// machine `~/.pi/agent/AGENTS.md` points into a dotfiles repo, so the literal
	// path is under the agent dir while `realpath` is nowhere near it. Comparing
	// only one form silently strips nothing (found the hard way).
	const roots = [resolve(agentDir), canonical(agentDir)];
	const under = (path: string): boolean =>
		[resolve(path), canonical(path)].some((at) =>
			roots.some((root) => at === root || at.startsWith(root + sep)),
		);
	const stripped = prompt.replace(
		/<project_instructions path="([^"]*)">[\s\S]*?<\/project_instructions>\n*/g,
		(match, path: string) => (under(path) ? "" : match),
	);
	// An emptied wrapper would announce a context file that is no longer there.
	return stripped.replace(
		/<project_context>\s*(?:Project-specific instructions and guidelines:\s*)?<\/project_context>\n*/g,
		"",
	);
}
