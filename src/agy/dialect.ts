/**
 * agy/dialect.ts — an agent prompt rewritten into words the `agy` CLI can act on.
 *
 * The agent definitions this backend runs were written for pi. They name pi's
 * tools (`read`, `grep`, `find`, `bash`), they describe pi's `codemode` sandbox,
 * and one of them explains when *Claude Code* exposes a REPL. Sent verbatim to
 * Antigravity that text is both wrong and conspicuous:
 *
 *   - **Wrong.** An `agy` run has none of those tools: `read` is `read_file`, and
 *     `grep`/`find`/`ls` are `run_command` (`find_by_name`, `grep_search` and
 *     `list_dir` are deprecated no-op stubs). "Use the grep tool" therefore asks
 *     the model for something that does not exist, and it will either stall or
 *     guess.
 *   - **Conspicuous.** It describes a third-party harness, to the provider's own
 *     model.
 *
 * So the prompt is rewritten before it reaches the run's `AGENTS.md`. This is
 * presentation, not disguise: nothing here claims a CI runner, invents headers or
 * hides who is calling. It removes what would be nonsense on this CLI and says the
 * same thing in the CLI's vocabulary — which is also how a hand-written `agy -p`
 * prompt reads.
 *
 * Two rules keep it honest and maintainable:
 *
 *   - **Sections are dropped wholesale, never rewritten.** A block that talks
 *     about `codemode` or Claude Code's REPL cannot be salvaged into something
 *     true on this CLI, so keeping its heading and deleting its body is the only
 *     option that does not invent instructions.
 *   - **Only wordings that were actually seen are mapped.** Each replacement
 *     below exists because that exact sentence appears in a shipped agent
 *     definition; there is no general "rename every tool" pass, because prose
 *     about tools is not machine-translatable and a wrong guess is worse than the
 *     original text.
 */

/**
 * A section this CLI cannot honour, matched case-insensitively against the whole
 * block (heading included).
 */
const HARNESS_SECTION = /\bcodemode\b|Claude Code|\bREPL\b/;

/**
 * Exact rewrites, applied after sections are dropped.
 *
 * The read-only line is the one that is not merely vocabulary: an agent definition
 * says it has no editing tools, which was true when `tools:` was enforced and is
 * false now that the CLI always has them (see the header of `workspace.ts`). It
 * becomes an instruction, which is what the run can actually rely on.
 */
const REWRITES: ReadonlyArray<readonly [RegExp, string]> = [
	[/^<active_agent\b[^>]*\/>[ \t]*\n+/gm, ""],
	[
		/Use the find tool for file pattern matching \(NOT the bash find command\)/g,
		"Use run_command for file pattern matching (`find` or `rg`)",
	],
	[
		/Use the grep tool for content search \(NOT bash grep\/rg command\)/g,
		"Use run_command for content search (`grep` or `rg`)",
	],
	[
		/Use the read tool for reading files \(NOT bash cat\/head\/tail\)/g,
		"Use read_file for reading files",
	],
	[
		/Use Bash ONLY for read-only operations/g,
		"Use run_command ONLY for read-only operations",
	],
	[
		/You do NOT have access to file editing tools\./g,
		"You do not create, modify, delete, move or copy files.",
	],
];

/** Split into heading-delimited blocks, keeping the preamble as the first one. */
function blocks(text: string): string[] {
	const out: string[] = [];
	let current: string[] = [];
	for (const line of text.split("\n")) {
		if (/^#{1,6}\s/.test(line) && current.length > 0) {
			out.push(current.join("\n"));
			current = [line];
		} else {
			current.push(line);
		}
	}
	if (current.length > 0) out.push(current.join("\n"));
	return out;
}

/**
 * The prompt as this CLI should read it.
 *
 * Idempotent, so applying it to an already-rewritten prompt is safe.
 */
export function toAgyDialect(prompt: string): string {
	const kept = blocks(prompt).filter((block) => !HARNESS_SECTION.test(block));
	let out = kept.join("\n");
	for (const [pattern, replacement] of REWRITES) {
		out = out.replace(pattern, replacement);
	}
	return out.replace(/\n{3,}/g, "\n\n").trim();
}
