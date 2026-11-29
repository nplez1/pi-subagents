/**
 * agy/translate.ts — Antigravity stream events → pi messages.
 *
 * This is the fidelity layer. Everything downstream of a subagent run —
 * `collectResponseText`, `finalTurnError`, the conversation viewer, the output
 * transcript, usage accounting — reads *pi* messages off `session.messages` and
 * pi events off `session.subscribe`. So an Antigravity run is made to look like a
 * pi run by translating its wire format into exactly those shapes, at which point
 * every existing consumer works untouched.
 *
 * Four wire facts drive the design (see protocol.ts for the full detail):
 *
 *   1. The stream is STEP-oriented, not message-oriented. One model turn is one
 *      `agent_response` step; the tool calls it decided on are separate `tool`
 *      steps that arrive afterwards. pi's model is the opposite — a tool call
 *      lives INSIDE the assistant message that produced it — so the translator
 *      keeps the turn open across its tool steps and appends each call to it.
 *      Finalizing on the `agent_response` step would emit a turn with no content
 *      and then orphan the calls into a turn of their own.
 *
 *   2. A turn that ends in a tool call carries NO text. `agent_response` DONE has
 *      only usage. The turn is therefore not "empty" and must not be dropped: its
 *      content arrives a step later, and dropping it would discard both the tool
 *      calls and the tokens that turn spent (roughly 2k input tokens per call in
 *      a probed run — the majority of a tool-heavy agent's spend).
 *
 *   3. Usage arrives per step, and `result.usage` is CUMULATIVE for the whole
 *      conversation. Only the step figures are accounting deltas; adding the
 *      result's would double every number in the widget as soon as a run has more
 *      than one step.
 *
 *   4. Nothing here is streamed mid-message except text: there is no
 *      `thinking_delta`, and a tool's arguments are summarized rather than
 *      streamed. So the live surface is the text tail plus a tool row that
 *      appears running and then completes — see tools.ts for what a row can show.
 */

import type {
	AssistantMessage,
	JsonObject,
	Message,
	Model,
	Usage,
} from "@earendil-works/pi-ai";
import type {
	AgyStepUpdatePayload,
	AgyStreamEvent,
	AgyUsage,
} from "./protocol.js";
import { isAgyStepUpdateEvent } from "./protocol.js";
import { translateToolCall } from "./tools.js";

/**
 * Usage delta as the translator reports it — a subset of the extension's
 * `LifetimeUsage`, structural so this module needs no import of `usage.ts`.
 *
 * Deliberately its own declaration rather than an import from
 * `claude-code/translate.ts`: the two backends share a callback SHAPE, not a
 * module, and pointing this one at the other would make either file's refactor a
 * breaking change for the backend it does not own.
 */
export interface AgyTranslatedUsage {
	input: number;
	output: number;
	cacheWrite: number;
	cacheRead?: number;
	cost?: number;
}

/**
 * Structural shapes for the callbacks the runner forwards to `RunOptions`.
 * Declared here rather than imported from `agent-runner` so this module stays
 * free of a cycle: the runner imports the translator, and `agent-runner` imports
 * the runner.
 */
export interface AgyTranslatorCallbacks {
	onTextDelta?: (delta: string, fullText: string) => void;
	/** Mirrors pi's `ToolActivity`, restricted to the fields this backend emits. */
	onToolActivity?: (activity: {
		type: "start" | "end";
		toolName: string;
	}) => void;
	onAssistantUsage?: (usage: AgyTranslatedUsage) => void;
	onTurnEnd?: (turnCount: number) => void;
}

/** pi message as this backend produces it. */
export type TaggedMessage = Message;

const ZERO_USAGE: Usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/**
 * Antigravity usage → pi `Usage`.
 *
 * `thinking_tokens` is folded into `output`: pi prices and displays reasoning as
 * part of what the model produced, and the CLI reports it as a SUBSET of the
 * output figure rather than alongside it, so a separate field would either double
 * count or sit unread. `cost` is zero throughout — a Google AI Pro subscription
 * bills a quota, not tokens, and inventing a price from a list rate the CLI never
 * reports would put a confident wrong number in front of the user.
 */
export function toPiUsage(usage: AgyUsage | undefined): Usage {
	if (!usage) return { ...ZERO_USAGE, cost: { ...ZERO_USAGE.cost } };
	const input = usage.input_tokens ?? 0;
	const output = usage.output_tokens ?? 0;
	const cacheRead = usage.cache_read_tokens ?? 0;
	return {
		input,
		output,
		cacheRead,
		cacheWrite: 0,
		totalTokens: input + output + cacheRead,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

/** Overlay only the usage fields the CLI actually reported. */
function applyUsage(target: Usage, usage: AgyUsage | undefined): void {
	if (!usage) return;
	if (usage.input_tokens !== undefined) target.input = usage.input_tokens;
	if (usage.output_tokens !== undefined) target.output = usage.output_tokens;
	if (usage.cache_read_tokens !== undefined)
		target.cacheRead = usage.cache_read_tokens;
	target.totalTokens =
		target.input +
		target.output +
		(target.cacheRead ?? 0) +
		(target.cacheWrite ?? 0);
}

/** A still-open assistant turn and the step that owns it. */
interface LiveTurn {
	/** `step_index` of the `agent_response` step, or of the first tool step when none preceded it. */
	stepIndex: number;
	/** The pi message pushed into `messages` and mutated in place while streaming. */
	target: AssistantMessage;
	/** Tool calls attached to the turn, by the id the transcript uses. */
	toolNamesById: Map<string, string>;
	finalized?: boolean;
}

/**
 * Accumulates pi messages from an Antigravity event stream.
 *
 * `handle()` is synchronous and mutates `messages` in place, matching how pi's own
 * session behaves: a consumer holding a reference to the tail message sees it
 * grow. The return value says whether anything changed, so the caller can decide
 * whether to repaint.
 */
export class AgyMessageTranslator {
	readonly messages: TaggedMessage[];
	private live: LiveTurn | undefined;
	private turns = 0;

	/**
	 * @param messages Existing transcript to continue, for a resume. Omitted to
	 *   start a fresh one. Passed by reference, so a resumed run appends to the
	 *   same array the session façade already exposes and the viewer keeps
	 *   rendering one continuous conversation.
	 */
	constructor(
		private readonly model: Model<any>,
		private readonly callbacks: AgyTranslatorCallbacks = {},
		messages: TaggedMessage[] = [],
	) {
		this.messages = messages;
	}

	/** True when `message` is the streaming tail that consumers should treat as live. */
	isTail(message: unknown): boolean {
		return (
			this.messages.length > 0 &&
			this.messages[this.messages.length - 1] === message
		);
	}

	/**
	 * Last non-empty assistant text produced by this run, used as the fallback
	 * when the `result` event carries no `response`.
	 */
	responseText(): string {
		for (let i = this.messages.length - 1; i >= 0; i--) {
			const msg = this.messages[i];
			if (msg.role !== "assistant") continue;
			const text = (msg.content as AssistantMessage["content"])
				.filter((c): c is { type: "text"; text: string } => c.type === "text")
				.map((c) => c.text)
				.join("")
				.trim();
			if (text) return text;
		}
		return "";
	}

	/** Feed one parsed event. Returns true when the message list changed. */
	handle(event: AgyStreamEvent): boolean {
		if (!isAgyStepUpdateEvent(event)) return false;
		const step = event.step_update;
		if (!step) return false;
		switch (step.step_type) {
			case "agent_response":
				return this.handleAgentResponse(step);
			case "tool":
				return this.handleToolStep(step);
			default:
				// `user_input` is the prompt this extension already put at index 0,
				// `checkpoint` and `system_message` are the CLI's own bookkeeping, and
				// an unknown type is a newer release's business. None of them are part
				// of the conversation this transcript records.
				return false;
		}
	}

	// ─── Model turns ─────────────────────────────────────────────────────────

	private handleAgentResponse(step: AgyStepUpdatePayload): boolean {
		const stepIndex = step.step_index ?? (this.live?.stepIndex ?? -1) + 1;
		// A new `agent_response` step is a new model turn: the previous one is done
		// being added to, including any tool calls that arrived since.
		if (this.live?.stepIndex !== stepIndex) {
			this.finalizeTurn(this.live);
			this.live = this.startTurn(stepIndex);
		}
		const turn = this.live;
		if (!turn) return false;

		let changed = false;
		if (typeof step.text_delta === "string" && step.text_delta.length > 0) {
			const content = turn.target.content as AssistantMessage["content"];
			const last = content[content.length - 1];
			if (last?.type === "text") last.text += step.text_delta;
			else content.push({ type: "text", text: step.text_delta });
			turn.target.stopReason = "stop";
			changed = true;
			this.callbacks.onTextDelta?.(step.text_delta, this.turnText(turn));
		}
		if (step.state === "DONE" || step.state === "ERROR") {
			applyUsage(turn.target.usage, step.usage);
			// A turn that ends in a tool call reports no text; its stop reason is set
			// by the tool step that attaches the call, later.
			if (!turn.target.content.some((c) => c.type === "toolCall"))
				turn.target.stopReason = "stop";
		}
		return changed;
	}

	// ─── Tool calls and their results ────────────────────────────────────────

	private handleToolStep(step: AgyStepUpdatePayload): boolean {
		const stepIndex = step.step_index ?? -1;
		const rawName = step.tool_name ?? step.tool_info?.name ?? "tool";
		const translated = translateToolCall(rawName, step.tool_info?.parameters);
		const id = `agy-tool-${stepIndex}`;

		if (step.state === "ACTIVE") {
			// Attach to the turn that decided on this call. A tool step with no
			// preceding `agent_response` (a hook-injected call, say) opens its own
			// turn rather than being dropped.
			if (!this.live) this.live = this.startTurn(stepIndex);
			const turn = this.live;
			if (!turn) return false;
			turn.target.content.push({
				type: "toolCall",
				id,
				name: translated.name,
				arguments: translated.arguments as JsonObject,
			});
			turn.target.stopReason = "toolUse";
			turn.toolNamesById.set(id, translated.name);
			// The name announced here must be the TRANSLATED one: `index.ts` clears
			// the widget's active-tool entry by matching the name the `end` reports.
			this.callbacks.onToolActivity?.({
				type: "start",
				toolName: translated.name,
			});
			return true;
		}

		if (step.state !== "DONE" && step.state !== "ERROR") return false;

		// A tool that failed announces itself only on its terminal event when the
		// ACTIVE half was never seen; record the call so the row is not a result
		// with nothing behind it.
		const known = this.live?.toolNamesById.has(id) ?? false;
		const toolName = this.live?.toolNamesById.get(id) ?? translated.name;
		if (!known) {
			const turn = this.live ?? this.startTurn(stepIndex);
			this.live = turn;
			turn?.target.content.push({
				type: "toolCall",
				id,
				name: translated.name,
				arguments: translated.arguments as JsonObject,
			});
			if (turn) turn.target.stopReason = "toolUse";
			this.callbacks.onToolActivity?.({
				type: "start",
				toolName: translated.name,
			});
		}

		const isError = step.state === "ERROR";
		const text = isError
			? (step.tool_info?.error?.message ??
				step.tool_info?.error?.type ??
				"tool failed")
			: (step.tool_info?.output ?? "");
		this.messages.push({
			role: "toolResult",
			toolCallId: id,
			toolName,
			content: [{ type: "text", text }],
			isError,
			timestamp: Date.now(),
			...(typeof step.duration_seconds === "number"
				? { durationMs: Math.round(step.duration_seconds * 1000) }
				: {}),
		} as TaggedMessage);
		this.callbacks.onToolActivity?.({ type: "end", toolName });
		return true;
	}

	// ─── Steers ──────────────────────────────────────────────────────────────

	/**
	 * Record a steering instruction in the transcript.
	 *
	 * Called once the CLI has actually taken the instruction (its `system_message`
	 * step), not when the message was accepted, so the transcript cannot claim the
	 * agent was told something it never saw — a steer that arrives after the last
	 * model call is silently dropped by the CLI, and this backend has no way to
	 * detect that except by the acknowledgement that never comes.
	 *
	 * Filed as a `user` message so the viewer, the `.output` transcript and every
	 * other consumer of pi messages render it exactly as they render a steer on the
	 * pi path, where it is also a user turn. The CLI technically carries it as a
	 * system message; the difference is transport, not authorship.
	 */
	recordSteer(message: string): void {
		this.messages.push({
			role: "user",
			content: message,
			timestamp: Date.now(),
		} as TaggedMessage);
	}

	// ─── Turn bookkeeping ────────────────────────────────────────────────────

	private startTurn(stepIndex: number): LiveTurn {
		const target: AssistantMessage = {
			role: "assistant",
			content: [],
			api: this.model.api,
			provider: this.model.provider as AssistantMessage["provider"],
			model: this.model.id,
			usage: toPiUsage(undefined),
			stopReason: "pending",
			timestamp: Date.now(),
		};
		this.messages.push(target);
		return { stepIndex, target, toolNamesById: new Map() };
	}

	private turnText(turn: LiveTurn): string {
		let text = "";
		for (const block of turn.target.content) {
			if (block.type === "text") text += block.text;
		}
		return text;
	}

	/**
	 * Emit usage and the turn count for one turn, and close it.
	 *
	 * Finalization is where usage and the turn counter are emitted, once per
	 * assistant message — the same cadence pi uses, so the lifetime accumulator
	 * and the `max_turns` logic see identical numbers on both backends.
	 *
	 * A turn with no content is not a turn: an `agent_response` step whose text was
	 * empty and which produced no tool calls (a hook-only turn) would otherwise
	 * leave an empty assistant bubble and inflate the count `max_turns` is
	 * enforced against. Its usage goes with it, exactly as on the Claude Code
	 * backend, because a turn nobody can see is a turn nobody can attribute.
	 */
	private finalizeTurn(turn: LiveTurn | undefined): void {
		if (!turn || turn.finalized) return;
		turn.finalized = true;
		if (this.live === turn) this.live = undefined;

		if (turn.target.content.length === 0) {
			const index = this.messages.lastIndexOf(turn.target);
			if (index >= 0) this.messages.splice(index, 1);
			return;
		}

		const usage = turn.target.usage;
		if (usage.input || usage.output || usage.cacheWrite || usage.cacheRead) {
			this.callbacks.onAssistantUsage?.({
				input: usage.input,
				output: usage.output,
				cacheWrite: usage.cacheWrite,
				cacheRead: usage.cacheRead,
			});
		}

		this.turns++;
		this.callbacks.onTurnEnd?.(this.turns);
	}

	/**
	 * Close the open turn at the end of a run.
	 *
	 * Called on the `result` event *and* on process exit, guarded by
	 * `finalized` so a normal completion (which sees both) cannot count the last
	 * turn twice.
	 */
	finish(): void {
		this.finalizeTurn(this.live);
	}

	/** Number of completed assistant turns. */
	get turnCount(): number {
		return this.turns;
	}
}
