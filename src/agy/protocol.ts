/**
 * agy/protocol.ts — the `agy --output-format stream-json` wire format.
 *
 * Established by probing the real CLI (1.5.20) and by reading its published
 * reference, which `antigravity.google/docs/cli/headless.md` documents in full —
 * unusually for a CLI, the stream protocol is a supported interface rather than
 * an implementation detail, so this file follows the document and notes where
 * the probe went beyond it.
 *
 * The stream is NDJSON, one object per line, and the shape is NOT Claude Code's:
 * every line is an envelope `{"event": <name>, <name>: <payload>}` rather than a
 * bare `{"type": ...}` object. Three event names exist:
 *
 *   init          once, at stream start: cwd, the tool list, the permission mode
 *   step_update   many: one per step transition, and once per streamed text chunk
 *   result        once, at the end: the outcome, the response, the spend
 *
 * Every type here is a *partial* description on purpose. The schema grows between
 * releases (`checkpoint`, `system_message`, `subagent_info` and `finished_reason`
 * all arrived after the first headless release), and an agent run must not break
 * because a newer CLI attached a field this file has never heard of. Readers
 * narrow defensively and ignore what they do not recognize; nothing validates
 * exhaustively. The one place a shape is load-bearing is the `result` event,
 * whose `usage`/`status` feed the accounting and the failure message.
 *
 * Wire notes worth keeping:
 *   - `--input-format stream-json` REQUIRES `--output-format stream-json`, and a
 *     prompt passed with `-p` is dropped in that mode — stdin is the only way in.
 *   - A stream session emits one `result` per `user` message, and the metadata
 *     counters (`num_turns`, `duration_seconds`, `usage`) are CUMULATIVE for the
 *     conversation, not per turn. `response` is the per-turn text.
 *   - Diagnostics — auth prompts, progress, permission notices, the warning for an
 *     unsupported input event — go to stderr. Only protocol objects go to stdout.
 *   - `step_index` is monotonic across the whole conversation, so a resumed run
 *     keeps counting from where the previous one stopped.
 */

/** Token accounting, as the CLI reports it. Cumulative for the session. */
export interface AgyUsage {
	input_tokens?: number;
	output_tokens?: number;
	thinking_tokens?: number;
	cache_read_tokens?: number;
	total_tokens?: number;
	[key: string]: unknown;
}

/** The `init` payload: the run's configuration. */
export interface AgyInitPayload {
	cwd?: string;
	/** Every tool the session exposes, by name. */
	tools?: string[];
	/** `request-review` by default, `always-proceed` under `--dangerously-skip-permissions`. */
	permission_mode?: string;
	/** Present only when `--model` was passed. */
	model?: string;
	/** Present only when `--agent` was passed. */
	agent?: string;
	/** Present only when `--json-schema` was passed. */
	json_schema?: unknown;
	[key: string]: unknown;
}

/**
 * Step categories. Documented as a "closed vocabulary", but read as open: a
 * release that adds one must not make the run misbehave, and an unrecognized
 * step is simply ignored by the translator.
 *
 *   user_input      the prompt we sent
 *   agent_response  the model's answer; `text_delta` carries streamed chunks
 *   tool            a tool call; `tool_info` carries the call and its result
 *   checkpoint      a context checkpoint
 *   system_message  a message a hook injected into the conversation
 */
export type AgyStepType =
	| "user_input"
	| "agent_response"
	| "tool"
	| "checkpoint"
	| "system_message"
	| (string & {});

/**
 * Step state. The reference documents `ACTIVE` and `DONE`; a tool that FAILS
 * reports `ERROR` in its place (probed: a `read_file` of a missing path), which
 * is exactly the signal the transcript needs to mark the tool result as an error.
 */
export type AgyStepState = "ACTIVE" | "DONE" | "ERROR" | (string & {});

/** A tool call and, once it has finished, its result. */
export interface AgyToolInfo {
	name?: string;
	/**
	 * The call's arguments, as the CLI chooses to serialize them.
	 *
	 * A SUMMARY, not the whole call: file contents and replacement text are not
	 * sent over the stream, so a `write_file` step carries only its path. The
	 * transcript therefore renders what the tool did, not the bytes it wrote.
	 */
	parameters?: Record<string, unknown>;
	/** Rendered output, for the tools that report one (`run_command`, `read_file`). */
	output?: string;
	/** Set when the tool failed; `state` is `ERROR` in that case. */
	error?: { type?: string; message?: string };
	[key: string]: unknown;
}

/** A nested Antigravity subagent's invocation details. */
export interface AgySubagentInfo {
	name?: string;
	[key: string]: unknown;
}

/** One `step_update` payload. */
export interface AgyStepUpdatePayload {
	conversation_id?: string;
	/** Monotonic across the conversation, so a resume continues the sequence. */
	step_index?: number;
	state?: AgyStepState;
	step_type?: AgyStepType;
	/** Canonical tool name, on tool steps. */
	tool_name?: string;
	/** A chunk of the response, on `agent_response` steps. */
	text_delta?: string;
	duration_seconds?: number;
	usage?: AgyUsage;
	tool_info?: AgyToolInfo;
	subagent_info?: AgySubagentInfo;
	[key: string]: unknown;
}

/**
 * Terminal state of a run. Only `SUCCESS` is a result worth returning; every
 * other value is a failure and the runner reports it. `RUNNING` and `WAITING`
 * mean the run did not reach a terminal state — a `result` carrying either one
 * says the CLI stopped early, not that it is still going.
 */
export type AgyResultStatus =
	| "SUCCESS"
	| "ERROR"
	| "CANCELED"
	| "INTERRUPTED"
	| "INVALID"
	| "WAITING"
	| "RUNNING"
	| (string & {});

/**
 * The terminal event of a turn, and the only authoritative spend figure.
 *
 * `finished_reason` (changelog, not the reference) explains an early end:
 * `print_timeout` when `--print-timeout` expired and `response` is partial,
 * `interrupted` when the run was cancelled, `error` for any other failure. It is
 * OMITTED when the turn finished normally.
 */
export interface AgyResultPayload {
	conversation_id?: string;
	status?: AgyResultStatus;
	/** The turn's final text. Per-turn, unlike the cumulative counters below. */
	response?: string;
	/** The CLI's own message when `status` is not `SUCCESS`. */
	error?: string;
	duration_seconds?: number;
	/** Cumulative turns for the conversation, not this turn's count. */
	num_turns?: number;
	usage?: AgyUsage;
	/** Present only when the run was started with `--json-schema`. */
	structured_output?: unknown;
	/** Echo of the enforced schema, when one was passed. */
	json_schema?: unknown;
	finished_reason?: string;
	[key: string]: unknown;
}

/** The `init` envelope. `conversation_id` sits at the top level, beside `init`. */
export interface AgyInitEvent {
	event: "init";
	conversation_id?: string;
	init?: AgyInitPayload;
	[key: string]: unknown;
}

export interface AgyStepUpdateEvent {
	event: "step_update";
	step_update?: AgyStepUpdatePayload;
	[key: string]: unknown;
}

export interface AgyResultEvent {
	event: "result";
	result?: AgyResultPayload;
	[key: string]: unknown;
}

/** Any event name this file has not heard of — skipped by the translator. */
export interface AgyOtherEvent {
	event: string;
	[key: string]: unknown;
}

export type AgyStreamEvent =
	| AgyInitEvent
	| AgyStepUpdateEvent
	| AgyResultEvent
	| AgyOtherEvent;

/**
 * Parse one line of the CLI's stdout.
 *
 * Returns `undefined` for blank lines and for anything that is not a JSON object
 * with a string `event`. That is not defensive padding: the CLI writes non-JSON
 * to stdout on some failure paths, and a stray banner must not take down a run
 * that is otherwise producing perfectly good events.
 */
export function parseAgyStreamLine(line: string): AgyStreamEvent | undefined {
	const trimmed = line.trim();
	if (!trimmed) return undefined;
	try {
		const parsed = JSON.parse(trimmed) as unknown;
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
			return undefined;
		const event = parsed as { event?: unknown };
		return typeof event.event === "string"
			? (parsed as AgyStreamEvent)
			: undefined;
	} catch {
		return undefined;
	}
}

/** Narrowing helpers, so consumers do not repeat string comparisons inline. */
export function isAgyInitEvent(event: AgyStreamEvent): event is AgyInitEvent {
	return event.event === "init";
}

export function isAgyStepUpdateEvent(
	event: AgyStreamEvent,
): event is AgyStepUpdateEvent {
	return event.event === "step_update";
}

export function isAgyResultEvent(
	event: AgyStreamEvent,
): event is AgyResultEvent {
	return event.event === "result";
}

/**
 * The one input message the CLI accepts.
 *
 * `user` is the only supported input event: `control_request` and
 * `control_response` are recognized but explicitly "not supported yet", and
 * every other name is skipped with a warning on stderr. `content` may be a
 * string or a list of `{"type":"text"}` blocks — the string form is used because
 * it is the same thing with less to get wrong, and a block type other than
 * `text` ends the session.
 *
 * Deliberately NOT a steering mechanism: a `user` message arriving mid-turn is
 * queued and answered as a SECOND turn with its own `result`, not folded into the
 * turn in flight. See runner.ts for what that means for `steer_subagent`.
 */
export function stdinUserMessage(content: string): string {
	return `${JSON.stringify({ event: "user", message: { content } })}\n`;
}
