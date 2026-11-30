/**
 * agy/dialect.ts — an agent's own instructions, rewritten into words the `agy`
 * CLI can act on.
 *
 * The agent definitions were written for pi. They name pi's tools (`read`,
 * `grep`, `find`, `bash`), they describe pi's `codemode` sandbox, and one of them
 * explains when *Claude Code* exposes a REPL. Sent verbatim to Antigravity that
 * text is both wrong and conspicuous:
 *
 *   - **Wrong.** An `agy` run has none of those tools: `read` is `read_file`, and
 *     `grep`/`find`/`ls` are `run_command` (`find_by_name`, `grep_search` and
 *     `list_dir` are deprecated no-op stubs). "Use the grep tool" therefore asks
 *     the model for something that does not exist.
 *   - **Conspicuous.** It describes a third-party harness, to the provider's own
 *     model.
 *
 * ## What this must never touch
 *
 * Only the AGENT's text is passed in — `AGENT_CONFIG.systemPrompt`, before the
 * prompt is assembled. Not the environment block, not the inherited project
 * context, not skills, not memory, not the worktree/workflow wrappers. An earlier
 * version ran over the whole assembled prompt and dropped any markdown block
 * mentioning `codemode` or Claude Code, which deleted a shipped agent's entire
 * body (its instructions happen to be about Claude Code plugins), took the
 * environment block with it when a context file mentioned either word, and cut a
 * `# Tool Usage` section in half. User and project text is not ours to rewrite;
 * if it mentions another harness, that is the author's business.
 *
 * ## The three rules, in order
 *
 *   1. **A section whose HEADING is about `codemode`** is dropped whole — heading,
 *      body and all. Keeping the heading and deleting the body would leave an
 *      instruction with no content.
 *   2. **A list item that mentions `codemode`/Claude Code/REPL** is dropped, with
 *      its indented continuation lines. Those items describe a sandbox this CLI
 *      does not have, and unlike a heading they sit inside sections that otherwise
 *      apply (`# Tool Usage` also holds the read-only rules).
 *   3. **Known sentences are rewritten** — each one below exists because that
 *      exact wording ships in an agent definition. There is no general
 *      "rename every tool" pass, because prose about tools is not machine
 *      translatable and a wrong guess is worse than the original text.
 */

/** A heading that introduces a sandbox this CLI does not have. */
const DROPPED_HEADING = /^#{1,6}[ \t]+.*\bcodemode\b/i;

/** A list item about that sandbox: the item and its indented continuation. */
const DROPPED_ITEM = /\bcodemode\b|Claude Code|\bREPL\b/;

/** Exact rewrites, applied after the drops. */
const REWRITES: ReadonlyArray<readonly [RegExp, string]> = [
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
		// A plain sentence, not a list item, so rule 2 does not reach it.
		/Use only read, bash, grep, find, ls, and `codemode`\./g,
		"Use only read-only operations: reading files and running read-only commands.",
	],
	[
		// Was true while the CLI enforced an agent file's `tools:`; it is not any
		// more (see the header of `workspace.ts`), so it becomes an instruction. The
		// shipped Plan body continues the sentence — "attempting to edit files will
		// fail" — so that clause is consumed with it rather than left dangling.
		/You do NOT have access to file editing tools(?:\s+—\s+attempting to edit files will fail)?\./g,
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

/** The indentation width of a line, counting a tab as four. */
function indentOf(line: string): number {
	let width = 0;
	for (const char of line) {
		if (char === " ") width++;
		else if (char === "\t") width += 4;
		else break;
	}
	return width;
}

/**
 * Remove the list items that describe an absent sandbox, with their continuation
 * lines. The match is against the WHOLE item: a wrapped bullet can carry the word
 * only on its second line (`… no\n  jq/sed/awk pipeline … That is a codemode
 * script.`), and matching the first line alone left those behind in the shipped
 * Plan body.
 *
 * A blank line ends an item unless more of it follows at deeper indentation, which
 * is how a wrapped list item is written.
 */
function withoutSandboxItems(block: string): string {
	const lines = block.split("\n");
	const out: string[] = [];
	let index = 0;
	while (index < lines.length) {
		const line = lines[index];
		if (!/^\s*[-*][ \t]/.test(line)) {
			out.push(line);
			index++;
			continue;
		}
		const base = indentOf(line);
		let end = index + 1;
		while (end < lines.length) {
			const next = lines[end];
			const blank = next.trim() === "";
			if (!blank && indentOf(next) <= base) break;
			// A blank line only belongs to the item when something deeper follows.
			if (
				blank &&
				!(end + 1 < lines.length && indentOf(lines[end + 1]) > base)
			) {
				break;
			}
			end++;
		}
		const item = lines.slice(index, end);
		if (!DROPPED_ITEM.test(item.join("\n"))) out.push(...item);
		index = end;
	}
	return out.join("\n");
}

/**
 * The agent's text as this CLI should read it. Idempotent, so applying it twice
 * is safe.
 */
export function toAgyDialect(agentText: string): string {
	const kept = blocks(agentText).filter((block) => {
		const heading = block.split("\n")[0] ?? "";
		return !DROPPED_HEADING.test(heading);
	});
	let out = kept.map(withoutSandboxItems).join("\n");
	for (const [pattern, replacement] of REWRITES) {
		out = out.replace(pattern, replacement);
	}
	return out.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * The `<active_agent name="…"/>` marker `buildAgentPrompt` adds.
 *
 * It is a machine contract on the pi side — permission/policy extensions parse it
 * out of a child's prompt — and meaningless to this CLI, which has no extensions to
 * parse it. Line-anchored and global because the marker is NOT always first: in
 * append mode it follows the inherited prefix (so that prefix stays a cacheable
 * byte-for-byte match with the parent session), and a start-anchored strip left it
 * sitting mid-prompt — found by capturing a real prompt, not by a unit test.
 */
export function withoutActiveAgentTag(prompt: string): string {
	return prompt.replace(/^<active_agent\b[^>]*\/>[ \t]*\n+/gm, "");
}
