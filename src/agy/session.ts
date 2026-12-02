/**
 * agy/session.ts — the `AgentSession`-shaped façade an Antigravity run presents
 * to the rest of the extension.
 *
 * `RunResult.session` is typed as pi's `AgentSession`, and a surprising amount of
 * the extension reads it structurally rather than using pi APIs:
 *
 *   - the conversation viewer reads `session.messages` every frame, subscribes
 *     for repaints, and asks `sessionManager.getCwd()` for its working directory;
 *   - `output-file.ts` streams `session.messages` to the `.output` transcript on
 *     `turn_end`;
 *   - `agent-manager.ts` reads `session.model` and `session.thinkingLevel` to
 *     make the run record authoritative, and calls `session.steer()` /
 *     `session.abort()`;
 *   - `usage.ts` reads `getSessionStats()` for the widget's token count.
 *
 * None of that is Antigravity-specific, so the cheapest honest integration is a
 * small object that answers exactly those reads — at which point the widget, the
 * viewer, the transcript and the usage accounting are the *same code* as for a pi
 * subagent, which is what "looks exactly like any other subagent" requires.
 *
 * What this deliberately does NOT implement is pi's agent loop: `prompt()`,
 * `agent`, `state`, `bindExtensions` and friends exist only on the pi path and are
 * never reached for an Antigravity run, because the runner branches away before
 * them. They are absent rather than stubbed so that a future caller reaching one
 * fails loudly instead of silently doing nothing.
 */

import type { AssistantMessage, Model } from "@earendil-works/pi-ai";
import type { TaggedMessage } from "./translate.js";

/**
 * Callbacks the runner installs so the façade can drive the live process.
 * Optional because a settled session has nothing left to steer or abort, and the
 * manager may hold a reference long after the process is gone.
 */
export interface AgySessionHooks {
	abort?: () => void;
	steer?: (message: string) => void;
}

/** Stats shape `usage.ts` reads (`SessionStatsLike`). */
export interface AgySessionStats {
	tokens: { input: number; output: number; cacheWrite: number };
	contextUsage?: { percent: number | null };
}

/** Listener signature, matching pi's `session.subscribe` usage. */
type Listener = (event: unknown) => void;

/**
 * Live view of one Antigravity subagent run.
 *
 * `messages` is the translator's array by reference, so the translator appending
 * or mutating the streaming tail is visible to every reader without a copy step.
 */
export class AgySession {
	/** pi-shaped message transcript, owned by the translator. */
	readonly messages: TaggedMessage[];
	readonly model: Model<any>;
	/**
	 * The pi thinking level this run asked for.
	 *
	 * Stored as the pi level rather than as the resolved `--effort`: the CLI's ladder
	 * depends on the model family (`agy/carbon` tops out at `high` while `agy/neon`
	 * reaches `xhigh`), and `buildAgyArgs` is what knows both, so a resume re-derives
	 * the same value from the same input. The record therefore shows what the agent
	 * asked for, which is what `agent-manager.ts` compares against.
	 */
	thinkingLevel?: string;
	readonly sessionManager: {
		getCwd(): string;
		getSessionFile(): string | undefined;
		getSessionId(): string;
	};
	/** Antigravity's own conversation id, usable with `--conversation`. */
	conversationId: string | undefined;
	/**
	 * The `AGENTS.md` this run was given.
	 *
	 * Held here as well as in the sidecar because an ABORTED run writes no sidecar
	 * (its conversation is not worth reopening), yet the session stays resumable — and
	 * a continuation without the instructions answered from its own judgement.
	 */
	systemPrompt?: string;
	/**
	 * How those instructions were carried: a Custom Agent, or the workspace's
	 * `AGENTS.md`.
	 *
	 * Held for the same reason as `systemPrompt` — an ABORTED run writes no sidecar,
	 * yet its continuation has to rebuild the same transport, or a restricted agent
	 * would be handed the default agent halfway through a conversation.
	 */
	agyTransport?: "agent-file" | "agents-md";
	/** The components its Custom Agent declared, for that rebuild. */
	agyTools?: string[];
	/**
	 * Whether this run can be continued.
	 *
	 * Unlike a pi session — which resume reuses as a live object — an Antigravity
	 * resume spawns a NEW process that must load the conversation from the CLI's
	 * own store. A run started with `persist_session: false` therefore cannot be
	 * continued at all, so the flag has to be remembered to report that plainly
	 * instead of surfacing the CLI's "conversation not found" error.
	 */
	persisted: boolean;

	private readonly listeners = new Set<Listener>();
	private hooks: AgySessionHooks;
	private closed = false;
	/**
	 * Steers that arrived before the run could deliver one.
	 *
	 * The manager publishes the session (`onSessionCreated`) and flushes its own
	 * queued steers BEFORE the driver installs its hooks, so a steer sent while the
	 * agent was queued — or in that first instant — would otherwise be accepted and
	 * silently dropped. They are held here and flushed once the prompt has gone out,
	 * so the instruction lands on the turn the user meant to redirect rather than
	 * ahead of the prompt itself.
	 */
	private readonly pendingSteers: string[] = [];

	constructor(args: {
		messages: TaggedMessage[];
		model: Model<any>;
		cwd: string;
		sessionFile?: string;
		conversationId?: string;
		systemPrompt?: string;
		agyTransport?: "agent-file" | "agents-md";
		agyTools?: string[];
		thinkingLevel?: string;
		persisted?: boolean;
		hooks?: AgySessionHooks;
	}) {
		this.messages = args.messages;
		this.model = args.model;
		this.thinkingLevel = args.thinkingLevel;
		this.conversationId = args.conversationId;
		this.systemPrompt = args.systemPrompt;
		this.agyTransport = args.agyTransport;
		this.agyTools = args.agyTools;
		this.persisted = args.persisted ?? false;
		this.hooks = args.hooks ?? {};
		const cwd = args.cwd;
		const sessionFile = args.sessionFile;
		const conversationId = args.conversationId;
		this.sessionManager = {
			getCwd: () => cwd,
			// `Record.sessionFile` gates the `@agent-<name>` resume path, which checks
			// `existsSync` before reopening. Returning the sidecar we actually write
			// keeps that path working; absent it, the agent is simply not resumable
			// across sessions, which is the same as an in-memory pi session.
			getSessionFile: () => sessionFile,
			getSessionId: () => conversationId ?? "",
		};
	}

	/** Install/replace the process hooks (the runner owns these). */
	setHooks(hooks: AgySessionHooks): void {
		this.hooks = { ...this.hooks, ...hooks };
	}

	/**
	 * Send steers that were buffered while the run was starting.
	 *
	 * Called by the driver immediately AFTER the initial prompt is written: a steer
	 * is an instruction about that prompt, so delivering it first would put it ahead
	 * of the work it redirects.
	 */
	flushPendingSteers(): void {
		if (!this.hooks.steer || this.pendingSteers.length === 0) return;
		for (const message of this.pendingSteers.splice(0))
			this.hooks.steer(message);
	}

	/**
	 * Re-open a closed session for a continuation run.
	 *
	 * `close()` stops event delivery at the end of a run; a resume reuses the same
	 * session object — the transcript is one continuous conversation — so delivery
	 * has to start again or the resumed turns never reach the viewer, the widget or
	 * the `.output` transcript.
	 */
	reopen(): void {
		this.closed = false;
	}

	subscribe(listener: Listener): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	/**
	 * Notify subscribers. The event payload is intentionally minimal: every
	 * consumer on this path either ignores it (the viewer repaints on any event) or
	 * narrows on `type` (`output-file` needs `turn_end`).
	 */
	emit(event: { type: string } & Record<string, unknown>): void {
		if (this.closed && event.type !== "turn_end") return;
		for (const listener of [...this.listeners]) {
			try {
				listener(event);
			} catch {
				// A subscriber throwing must not abort the run's event pump.
			}
		}
	}

	/** Stop delivering events and forget listeners, at the end of a run. */
	close(): void {
		this.closed = true;
		this.listeners.clear();
		this.hooks = {};
	}

	/**
	 * pi renderers for a tool name. Always `undefined`: pi's own built-in
	 * definitions already cover every name `tools.ts` maps to (read, write, edit,
	 * bash), and the viewer falls back to them whenever this returns nothing.
	 * Returning a hand-built definition would be a second, drifting copy of
	 * renderers pi already owns.
	 */
	getToolDefinition(_name: string): undefined {
		return undefined;
	}

	/**
	 * Token totals for the widget/viewer.
	 *
	 * `contextUsage.percent` is always null. The CLI reports tokens but not a
	 * context-window utilisation, and the synthetic model carries no
	 * `contextWindow` to divide by — inventing a percentage from a guessed window
	 * would put a confident wrong number in front of the user. Null renders as
	 * "unavailable", which is true.
	 *
	 * Token counts SUM the transcript's assistant messages, so they survive exactly
	 * as long as the messages do and agree with what the viewer shows.
	 */
	getSessionStats(): AgySessionStats {
		let input = 0;
		let output = 0;
		let cacheWrite = 0;
		for (const msg of this.messages) {
			if ((msg as { role?: string }).role !== "assistant") continue;
			const usage = (msg as unknown as AssistantMessage).usage;
			if (!usage) continue;
			input += usage.input ?? 0;
			output += usage.output ?? 0;
			cacheWrite += usage.cacheWrite ?? 0;
		}
		return {
			tokens: { input, output, cacheWrite },
			contextUsage: { percent: null },
		};
	}

	/**
	 * Steer the live run: hand the agent an instruction at its next model call.
	 *
	 * The transport is a `PreInvocation` hook in this run's workspace, which prints
	 * an `injectSteps` payload the CLI adds to the model's context. `PreInvocation`
	 * fires before every model call, so the instruction is seen as soon as the tool
	 * that was in flight finishes — the same "after the current tool execution"
	 * contract the Claude Code backend gives, reached by a different route (probed
	 * against 1.5.20: a steer written 5 s into a 14 s command was obeyed, and the
	 * step the run had planned next never happened).
	 *
	 * The CLI has no interrupt channel at all — a `user` message on stdin is queued
	 * and answered as a SECOND turn, and `control_request` is "not supported yet" —
	 * so this is the only way to change a running turn's course, and it is why a
	 * steer here cannot stop a tool that is already executing: abort does that.
	 */
	async steer(message: string): Promise<void> {
		if (!this.hooks.steer) {
			// Nothing to send to yet. The manager has already reported this steer as
			// accepted, so dropping it here would lose it silently.
			if (!this.closed) this.pendingSteers.push(message);
			return;
		}
		this.hooks.steer(message);
	}

	/** Interrupt the live process; a no-op once it has settled. */
	abort(): void {
		this.hooks.abort?.();
	}
}

/**
 * Structural test for "is this the Antigravity façade", used by the runner and by
 * `resumeAgent`/`getAgentConversation` to branch without an `instanceof` that a
 * clone or a proxy could defeat.
 */
export function isAgySession(session: unknown): session is AgySession {
	return session instanceof AgySession;
}

/**
 * Antigravity's own conversation id for a run, when the session is one.
 *
 * Absent for a pi-backed run: that session's id names a pi transcript, which means
 * nothing to the `agy` CLI, so publishing it would invite a host to join two
 * unrelated conversations.
 */
export function agyProviderConversationId(
	session: unknown,
): string | undefined {
	if (!(session instanceof AgySession)) return undefined;
	return session.conversationId;
}
