/**
 * agy/tools.ts — Antigravity tool calls, restated as pi tool calls, and the
 * tool policy that keeps a restricted agent restricted.
 *
 * ## Rendering
 *
 * The conversation viewer renders a tool call by looking up a pi tool
 * *definition* by name and feeding it the call's arguments
 * (`conversation-viewer.ts` → `toolDefinitionFor`). Antigravity names its tools
 * `read_file`/`write_file`/`edit_file`/`run_command` and keys them on `Path` and
 * `CommandLine`; pi names the same operations `read`/`write`/`edit`/`bash` and
 * keys them on `path` and `command`. Left alone, every tool row in an
 * Antigravity subagent would fall through to the generic "unknown tool" card and
 * the agent would visibly not look like a pi subagent — which is the entire point
 * of this backend.
 *
 * What is mapped is what the stream actually carries. That is a SHORT list on
 * purpose: `agy --output-format stream-json` reports a SUMMARY of each call's
 * arguments, not the whole call. A `write_file` step arrives with its `Path` and
 * nothing else — the bytes it wrote never cross the wire — so the renderer is
 * given a path and no body rather than an invented one. A `read_file` step
 * carries `Path` and, once it finishes, a one-line summary ("2 lines, 12 bytes")
 * where pi's `read` shows the file. The row says what the tool did; the
 * transcript is not a replay of the file contents.
 *
 * Argument renaming is deliberately *additive*: recognized keys are renamed and
 * every other key is passed through untouched, unlike the Claude Code mapping
 * which rebuilds a strict shape. There, the CLI sent complete parsed arguments
 * and a leftover key would render twice. Here the arguments are a partial summary
 * whose exact keys are a CLI implementation detail (`run_command` also carries
 * `WaitMsBeforeAsync`, `toolSummary`, `IsDaemon`), so dropping what this file does
 * not recognize would discard the only description of the call there is.
 *
 * ## Policy
 *
 * A pi agent's `tools:` and `disallowed_tools:` decide what it may call, and on the
 * pi path that is enforced by not creating the tools. Claude Code enforces it with
 * `--tools`/`--disallowedTools`. Antigravity's equivalent is the `tools:` list in a
 * Custom Agent's YAML frontmatter, and this backend no longer uses it: from 1.5.17 a
 * session started through an agent file bills at 4x the quota per token
 * (`antigravity-cli#1890`, closed "intentional"), so the same information travels as
 * a `## Tool policy` section of the run's `AGENTS.md` — an instruction to the model
 * rather than a boundary. `withoutAgyDisallowedTools` does the deny-list arithmetic
 * for that text.
 *
 * Two things about the component registry stay load-bearing, both probed on 1.5.20,
 * because they decide what that text can sensibly name:
 *
 *   - **Declaring nothing is not "everything".** A Custom Agent with no `tools:`
 *     key got a read-mostly default (`read_file`, `generate_image`, `search_web`,
 *     `send_message`, `schedule`, `manage_task`) — no `run_command`, no
 *     `write_file`, no `edit_file`. The default agent has the full set, which is
 *     why a restriction can only ever be expressed as words now.
 *   - **`find_by_name`, `grep_search`, `list_dir`, `multi_replace_file_content`,
 *     `read_url_content`, `notebook_edit`, `wait` and `ask_permission` are
 *     deprecated no-ops**: accepted without error, registering nothing. So pi's
 *     `grep`/`find`/`ls` have no Antigravity counterpart and map to `run_command`,
 *     which is also how the CLI's own default agent searches.
 *
 * An earlier version enforced the policy with a `PreToolUse` hook instead. That
 * worked, but it was worse in every way: it depended on a POSIX shell inside the
 * hook, it denied a call rather than not offering it, and it could only ever deny
 * the names it knew about. The frontmatter is the CLI's own boundary.
 */

import { BUILTIN_TOOL_NAMES } from "../agent-types.js";

/**
 * One translation rule. `args` renames a wire argument key to its pi equivalent;
 * unlisted keys are kept as they arrived (see the module note).
 */
interface ToolMapping {
	/** pi tool name that owns the renderer. */
	to: string;
	/** Antigravity argument key → pi argument key. */
	args?: Record<string, string>;
}

/**
 * Keyed by the tool name as it appears in a `step_update`'s `tool_name`.
 *
 * That name is not the one `init.tools` advertises: the session's registered
 * tools (`view_file`, `write_to_file`, `replace_file_content`, …) are reported by
 * the CLI under the short names below (probed on 1.5.20 — a write is advertised
 * as `write_to_file` and reported as `write_file`). Both spellings are listed,
 * because which one a release reports is not guaranteed and a misnamed row is the
 * failure this file exists to prevent. The hook matcher uses the same names, so
 * both spellings must be denied too.
 */
const TOOL_MAPPINGS: Record<string, ToolMapping> = {
	read_file: { to: "read", args: { Path: "path" } },
	view_file: { to: "read", args: { Path: "path" } },
	write_file: { to: "write", args: { Path: "path" } },
	write_to_file: { to: "write", args: { Path: "path" } },
	edit_file: { to: "edit", args: { Path: "path" } },
	replace_file_content: { to: "edit", args: { Path: "path" } },
	multi_replace_file_content: { to: "edit", args: { Path: "path" } },
	sed_file: { to: "edit", args: { Path: "path" } },
	run_command: { to: "bash", args: { CommandLine: "command" } },
};

/** Result of translating one tool call. */
export interface TranslatedToolCall {
	name: string;
	arguments: Record<string, unknown>;
	/** True when a pi renderer was found for this call. */
	mapped: boolean;
}

/**
 * Translate an Antigravity tool call into its pi spelling.
 *
 * An unrecognized tool keeps its own name and receives its arguments untouched,
 * so a generic card can still show what happened rather than an empty payload.
 */
export function translateToolCall(
	name: string,
	input: Record<string, unknown> | undefined | null,
): TranslatedToolCall {
	const raw = (input ?? {}) as Record<string, unknown>;
	const mapping = TOOL_MAPPINGS[name];
	if (!mapping) return { name, arguments: { ...raw }, mapped: false };

	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(raw)) {
		out[mapping.args?.[key] ?? key] = value;
	}
	return { name: mapping.to, arguments: out, mapped: true };
}

/**
 * The pi tool names this module can render. Exposed so tests can assert the
 * table stays in sync with pi's built-ins: a mapping to a name pi does not define
 * would render an unknown card under a pi name, which reads as a bug rather than
 * as a foreign tool.
 */
export const MAPPED_PI_TOOL_NAMES: readonly string[] = [
	...new Set(Object.values(TOOL_MAPPINGS).map((m) => m.to)),
];

/** Whether every name the table maps to is a real pi built-in. */
export function mappedNamesAreBuiltins(): boolean {
	return MAPPED_PI_TOOL_NAMES.every((name) =>
		(BUILTIN_TOOL_NAMES as readonly string[]).includes(name),
	);
}

/**
 * The Antigravity components that provide each pi built-in.
 *
 * One entry per pi name rather than one per Antigravity tool, because the
 * direction of the question changed: this builds what an agent MAY call, so a
 * missing pi name removes a capability whereas a missing Antigravity name would
 * only have widened the old deny list.
 *
 * `grep`, `find` and `ls` all resolve to `run_command`, and that is not a
 * shortcut: the CLI registers `find_by_name`, `grep_search`, `list_dir` as
 * deprecated no-op stubs that expose nothing, so the shell is the only path to
 * those operations — which is also the route the CLI's own default agent takes.
 *
 * `task` is absent on purpose: pi gates further delegation by `max_subagent_depth`
 * rather than by `tools:`, and Antigravity's nesting surfaces
 * (`invoke_subagent`, `define_subagent`) are not something a pi tool list speaks to.
 */
const PI_TO_AGY_TOOLS: Readonly<Record<string, readonly string[]>> = {
	read: ["read_file"],
	write: ["write_file"],
	edit: ["edit_file"],
	bash: ["run_command"],
	grep: ["run_command"],
	find: ["run_command"],
	ls: ["run_command"],
};

/**
 * What an agent that declared nothing may call, in a stable order.
 *
 * The CLI's own default for a Custom Agent without `tools:` is read-mostly and has
 * no `run_command`/`write_file`/`edit_file` (probed), so an agent that never
 * narrowed its tools would silently be unable to do the work the pi path would run
 * it for. This list is therefore declared explicitly, and it is the same set for
 * every unrestricted agent.
 *
 * `manage_task` is not listed because the CLI always registers it; naming it
 * changes nothing. Browser, desktop, swarm and marketplace components are
 * deliberately left out: a pi subagent has no counterpart for them, and handing a
 * delegating agent a way to drive a GUI or post to a swarm board is not something
 * `tools: *` was ever able to express.
 */
export const AGY_DEFAULT_TOOLS: readonly string[] = [
	"read_file",
	"write_file",
	"edit_file",
	"run_command",
	"search_web",
	"generate_image",
	"send_message",
	"schedule",
	"ask_question",
	"invoke_subagent",
	"define_subagent",
	"manage_subagents",
];

/**
 * Whether a declaration is really "all built-ins".
 *
 * Non-empty on purpose: `tools: none` parses to an empty list, which is a
 * restriction (no built-in tools), not an absence of one.
 */
function namesEveryPiBuiltin(declared: readonly string[]): boolean {
	return (
		declared.length > 0 &&
		BUILTIN_TOOL_NAMES.every((name) => declared.includes(name))
	);
}

/**
 * The components an agent declared: the enforced `tools:` list of the run's Custom
 * Agent, or — on the `AGENTS.md` transport, where that frontmatter is unavailable —
 * the advisory list `buildAgentsMd` states.
 *
 * `undefined` means the agent declared nothing, which `parseToolsField` fills with
 * every pi built-in — indistinguishable from `tools: *`. Either way the agent asked
 * to be unrestricted, so it gets `AGY_DEFAULT_TOOLS`: NOT the CLI's own default,
 * which is narrower than the pi path in a way that would silently break write and
 * shell work.
 *
 * An empty result is `tools: none`, or a list naming only tools neither side knows.
 * It stays `[]` here and `AGENTS.md` describes it as having no components at all.
 * This used to be written as an agent file's `tools: []`, which the CLI honoured as
 * "nothing but the always-registered `manage_task`" (probed) — the same thing pi
 * grants for a list that matches nothing. That frontmatter is the 4x billing path
 * now, so the list is advice rather than a boundary (see `workspace.ts`).
 */
export function agyToolAllowList(
	declaredToolNames: string[] | undefined,
	options: { wildcard?: boolean } = {},
): string[] {
	if (!declaredToolNames) return [...AGY_DEFAULT_TOOLS];
	if (options.wildcard ?? namesEveryPiBuiltin(declaredToolNames)) {
		return [...AGY_DEFAULT_TOOLS];
	}
	const allowed: string[] = [];
	const seen = new Set<string>();
	for (const raw of declaredToolNames) {
		for (const tool of PI_TO_AGY_TOOLS[raw.trim().toLowerCase()] ?? []) {
			if (seen.has(tool)) continue;
			seen.add(tool);
			allowed.push(tool);
		}
	}
	return allowed;
}

/**
 * Remove an agent's explicit `disallowed_tools:` from its allow list.
 *
 * A deny list only ever removes something the user named, so an entry with no
 * Antigravity equivalent is dropped rather than guessed at; a pi built-in expands
 * to every component that provides it.
 */
export function withoutAgyDisallowedTools(
	allowList: readonly string[],
	disallowed: readonly string[] | undefined,
): string[] {
	if (!disallowed?.length) return [...allowList];
	const removed = new Set<string>();
	for (const raw of disallowed) {
		const name = raw.trim().toLowerCase();
		if (!name) continue;
		for (const tool of PI_TO_AGY_TOOLS[name] ?? []) removed.add(tool);
		// An Antigravity name, or an alias the transcript table knows.
		if (TOOL_MAPPINGS[raw.trim()]) removed.add(raw.trim());
	}
	return allowList.filter((tool) => !removed.has(tool));
}
