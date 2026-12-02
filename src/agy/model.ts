/**
 * agy/model.ts — the `agy/*` model spec, and the synthetic pi `Model` that
 * stands in for it.
 *
 * A subagent whose model is spelled `agy/neon` is executed by the external
 * `agy` CLI (Google Antigravity CLI, print mode) instead of a pi session.
 * Nothing else about the spawn changes: the same agent frontmatter, the same
 * Agent-tool parameters, the same widget, conversation viewer and usage
 * accounting. Only the backend that produces the events differs.
 *
 * This mirrors `claude-code/model.ts` deliberately, down to the reason backend
 * selection rides on the *resolved model* rather than a new config field: every
 * spawn path already resolves a model string to a `Model` and threads that
 * object down through `AgentInvocation` → `SpawnOptions` → `RunOptions`, so
 * detecting the spec here routes all of them (the `Agent` tool, the nested
 * delegation tools, workflow `agent()` calls, the scheduler, the
 * cross-extension RPC bridge, `/subagents` defaults and the runner's own
 * fallback) without any of them having to know Antigravity exists.
 *
 * The cost of that choice is the same: a synthetic `Model` reaches code paths
 * that assume a real registry entry. It is only consulted for `provider`, `id`,
 * `name` (via `describeModel`) and equality, and the run branches away before
 * any of them reach pi's session machinery — but a synthetic model must never be
 * handed to `createAgentSession`.
 */

import type { Model } from "@earendil-works/pi-ai";
import { effortForThinkingLevel } from "../claude-code/model.js";
import { readBackendSetting, settingsFileSignature } from "../settings.js";

/**
 * Provider id used for the synthetic model. Not a pi provider — no entry in
 * `models-store.json` claims it, and `enabledModels` never contains it, which is
 * why the scope check has to special-case it rather than resolve it.
 */
export const AGY_PROVIDER = "agy";

/** `agy/` prefix, as authored in frontmatter and the `Agent` tool's `model`. */
const AGY_PREFIX = `${AGY_PROVIDER}/`;

/**
 * The models this backend offers as short aliases, and the effort rungs each one
 * actually has.
 *
 * Both halves are needed. `agy --model` takes a FAMILY id (`gemini-4-neon`) and
 * resolves the effort from `--effort`, but it also accepts a fully-qualified id
 * (`gemini-4-neon-high`) and then REFUSES a separate `--effort` as a conflict —
 * so the two spellings cannot be mixed. And the families disagree about their
 * ceiling, which the CLI enforces rather than clamps: `--model gemini-4-carbon
 * --effort xhigh` is an error, not a downgrade to `high`.
 *
 * So this table is what lets `thinking: xhigh` on an `agy/carbon` agent run at
 * Carbon's real ceiling instead of failing to start at all. It is a convenience
 * list and it does go stale when a family is retired — which is why an unknown
 * spec is passed through to `--model` untouched (see `resolveAgyModel`) rather
 * than validated here. `agy models` is the authority.
 *
 * Argon exists in the CLI but is deliberately NOT an alias here: the five named
 * below are the set this backend offers in the picker. A full id still works.
 */
export const AGY_MODEL_ALIASES = {
	neon: { model: "gemini-4-neon", efforts: ["low", "medium", "high", "xhigh"] },
	carbon: { model: "gemini-4-carbon", efforts: ["low", "medium", "high"] },
	hydrogen: {
		model: "gemini-4-hydrogen",
		efforts: ["low", "medium", "high", "xhigh"],
	},
	opus: { model: "claude-opus-5-5", efforts: ["low", "medium", "high"] },
	sonnet: { model: "claude-sonnet-5-5", efforts: ["low", "medium", "high"] },
} as const satisfies Record<
	string,
	{ model: string; efforts: readonly string[] }
>;

/** Alias name → its family, for the type above. */
type AgyAlias = keyof typeof AGY_MODEL_ALIASES;

/**
 * The aliases offered by the `/subagents` model picker, in the order the CLI
 * lists them. A convenience list, not a registry: the spec after `agy/` is
 * resolved by the CLI, and `custom…` in the picker still accepts full ids.
 */
export const AGY_MODEL_ALIAS_NAMES: readonly AgyAlias[] = [
	"neon",
	"carbon",
	"hydrogen",
	"opus",
	"sonnet",
];

/**
 * Effort rungs the CLI accepts at all, lowest first — the order the picker and
 * the clamping below both use.
 */
const AGY_EFFORT_LADDER: readonly string[] = [
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
];

/**
 * Whether this install may run the Antigravity backend at all. Defaults to
 * `true`, so an existing setup is unchanged.
 *
 * The switch exists for machines that cannot use the external CLI — no `agy`
 * binary, or no Google AI subscription behind it — while the same models remain
 * reachable elsewhere. On such a machine the backend must be neither selectable
 * nor silently substituted: an `agy/neon` that fell through to fuzzy registry
 * matching could land on whatever else spells "neon".
 *
 * Module state rather than a parameter, matching `isClaudeCodeEnabled`
 * (claude-code/model.ts) and `scopeModels` (model-scope.ts): resolution happens
 * in `resolveModel`, which is called from the Agent tool, the cross-extension RPC
 * bridge, workflows, the scheduler and the runner's fallback — threading a
 * settings scope through all of them would mean six ways to forget it.
 *
 * `undefined` means "no file set it", which reads as enabled. Keeping the two
 * apart matters when writing settings back, and is why this key is NOT part of
 * the settings-menu snapshot: a snapshot records the EFFECTIVE value, which would
 * freeze today's default `true` into a project file and silently shadow a `false`
 * set globally later.
 *
 * The value is re-read from disk (mtime-guarded by `settingsFileSignature`) rather
 * than captured once at extension start, so a machine whose backend was switched
 * off in `subagents.json` cannot have the report promise a stage the spawn then
 * turns down.
 */
let agySetting: boolean | undefined;

/** Cache of the last file read; `signature` changes when either file does. */
let fileCache: { signature: string; value: boolean | undefined } | undefined;

function fileSetting(cwd: string): boolean | undefined {
	const signature = settingsFileSignature(cwd);
	if (fileCache?.signature === signature) return fileCache.value;
	const value = readBackendSetting("agy", cwd);
	fileCache = { signature, value };
	return value;
}

/** `cwd` is the project scope; the callers default to the session's, tests to theirs. */
export function isAgyEnabled(cwd: string = process.cwd()): boolean {
	// Disk wins; the module value covers the one case disk cannot — a menu write
	// that failed to persist, which is reported as "session only" at the time.
	return (fileSetting(cwd) ?? agySetting) !== false;
}

/**
 * The session-only value, the one thing a file cannot express: set by a menu
 * toggle whose write FAILED, and cleared by any write that succeeded. Exported so
 * the settings events can publish it — a listener must not be handed the effective
 * value instead, which is usually just the file's, re-published.
 */
export function getAgySessionSetting(): boolean | undefined {
	return agySetting;
}

/** `undefined` restores the default (enabled), for a file that stops setting it. */
export function setAgyEnabled(value: boolean | undefined): void {
	agySetting = value;
	// A write may land in the same millisecond as the one the cache recorded.
	fileCache = undefined;
}

/**
 * The refusal for an `agy/*` spec on a machine with the backend switched off.
 * Names the switch and the way out, because the model string itself looks valid
 * and nothing else in the system would explain why it will not run.
 */
export function agyDisabledMessage(input: string): string {
	return [
		`The Antigravity backend is disabled on this machine, so "${input}" cannot run.`,
		'It is switched off by `"agy": false` in subagents.json — /subagents → Settings → Antigravity.',
		"Pick a model from a provider pi serves instead (see /subagents), or remove that setting to",
		"re-enable the backend.",
	].join(" ");
}

/**
 * Cheap shape test for a raw model *string* (`"agy/neon"`), before any
 * resolution. Requires a non-empty spec, so a bare `"agy/"` is not an
 * Antigravity request and falls through to the registry, where it fails loudly
 * as an unknown model instead of spawning a CLI whose `--model` is empty.
 */
export function isAgyModelSpec(input: string | undefined): boolean {
	if (typeof input !== "string") return false;
	const trimmed = input.trim();
	return trimmed.startsWith(AGY_PREFIX) && trimmed.length > AGY_PREFIX.length;
}

/** The part after `agy/`, as authored. */
export function agyModelSpec(input: string): string {
	return input.trim().slice(AGY_PREFIX.length);
}

/**
 * Marker carried by the synthetic model, so the backend is recognized by what
 * this module built rather than by the provider string alone.
 *
 * A plain `provider === "agy"` test would also match a *real* pi provider named
 * `agy` (a user can define one), silently routing that provider's models to the
 * external CLI. The marker is a plain enumerable property, so it survives a
 * structured clone or a cross-extension RPC hop — which is why the check is keyed
 * on the object rather than on identity.
 */
export const AGY_BACKEND_MARKER = "agyBackend";

/**
 * Whether a resolved model selects the Antigravity backend. Takes a structural
 * argument because callers check it at different points in resolution —
 * `checkModelScope` sees a bare `{ provider, id }`, which a nominal `Model`
 * signature would reject.
 */
export function isAgyModel(
	model:
		| { provider?: string; id?: string; agyBackend?: boolean }
		| undefined
		| null,
): boolean {
	return model?.provider === AGY_PROVIDER && model.agyBackend === true;
}

/**
 * Build the stand-in `Model` for an `agy/*` spec.
 *
 * Fields are filled to satisfy pi's `Model` interface rather than to be
 * meaningful: `contextWindow`/`maxTokens`/`cost` are zero because the CLI reports
 * its own usage and prices nothing (a Google AI Pro subscription has no per-token
 * price to report), so this object never prices anything. `reasoning` is true
 * because every model in the family table reasons, which keeps the thinking-level
 * surfaces from hiding the control the `--effort` mapping drives.
 */
export function createAgyModel(input: string): Model<any> {
	return buildAgyModel(agyModelSpec(input));
}

/**
 * The reverse: a bare spec taken from a sidecar (`"neon"`) back into the
 * synthetic model. Used when a resume is dispatched by the sidecar rather than by
 * an `agy/*` model string the caller supplied.
 */
export function agyModelFromSpec(spec: string): Model<any> {
	return buildAgyModel(spec);
}

function buildAgyModel(spec: string): Model<any> {
	return {
		id: spec,
		name: spec,
		// Truthful rather than convenient: what is on the other end is the
		// Antigravity CLI's own agent loop, not an HTTP API this file could name.
		api: "agy-cli",
		provider: AGY_PROVIDER,
		// What `isAgyModel` keys on: the provider string alone is not enough, since
		// a user-defined pi provider may be called `agy` too.
		agyBackend: true,
		baseUrl: "",
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 0,
		maxTokens: 0,
	} as unknown as Model<any>;
}

/** The CLI invocation a spec resolves to: `--model` always, `--effort` sometimes. */
export interface AgyModelSelection {
	/** The value for `--model`. */
	model: string;
	/** The value for `--effort`, or undefined to leave the CLI's default alone. */
	effort?: string;
}

/**
 * Clamp a requested effort to one the family actually has.
 *
 * Downward only, to the highest rung at or below the request: `xhigh` on Carbon
 * runs at `high`, because the CLI treats anything else as a usage error and a
 * "thinking: xhigh" agent that refuses to start is worse than one that reasons a
 * notch less. Never upward — that would spend more than the agent asked for.
 */
function clampEffort(requested: string, efforts: readonly string[]): string {
	if (efforts.includes(requested)) return requested;
	const rank = AGY_EFFORT_LADDER.indexOf(requested);
	if (rank < 0) return efforts[0];
	for (let i = rank; i >= 0; i--) {
		const candidate = AGY_EFFORT_LADDER[i];
		if (efforts.includes(candidate)) return candidate;
	}
	return efforts[0];
}

/**
 * The pi thinking level as an `agy --effort` value.
 *
 * The two scales nearly meet, with one asymmetry at each end: pi has `minimal`
 * and the CLI does not (its floor, `low`, is already "spend as little as
 * possible"), and the CLI's models top out at `xhigh` while pi also has `max`.
 * Folding `minimal` into `low` and `max` into `xhigh` keeps both settings
 * accepted — the alternative, dropping them, would silently run the agent at the
 * CLI's default and make the frontmatter a lie. Per-model ceilings are applied
 * separately by `clampEffort`, so a `max` on an `opus`-family agent lands on
 * `high` rather than on a rejected `xhigh`.
 *
 * `undefined` returns nothing, so the flag is omitted and the CLI's own default
 * applies — which is what `thinking:` unset means for a pi agent too.
 */
export function agyEffortForThinkingLevel(
	level: string | undefined,
): string | undefined {
	const mapped = effortForThinkingLevel(level);
	if (mapped === "max") return "xhigh";
	return mapped;
}

/**
 * Resolve the spec after `agy/` into the CLI's `--model` and `--effort`.
 *
 * Three spellings, in the order the checks run:
 *
 *   1. `neon` — an alias. `--model gemini-4-neon`, plus `--effort` from the
 *      agent's thinking level, clamped to that family's rungs.
 *   2. `neon-high` — an alias with the effort baked into the spec. The effort
 *      rung is part of the model id and the CLI REJECTS a separate `--effort`
 *      alongside it, so none is passed and the agent's thinking level is
 *      overridden on purpose: naming the rung is the more specific request.
 *      A rung the family does not have is clamped, same as case 1.
 *   3. anything else (`gemini-4-argon-medium`, a new release's id) — passed to
 *      `--model` verbatim with the thinking level's effort alongside. Not
 *      validated here: a table of ids would go stale with every model release,
 *      and `agy models` is the authority. If the CLI rejects it, its own message
 *      ("model … is not recognized as a known model") is the one the user needs.
 */
export function resolveAgyModel(
	spec: string,
	thinkingLevel?: string,
): AgyModelSelection {
	const wanted = spec.trim();
	const lower = wanted.toLowerCase();
	const requested = agyEffortForThinkingLevel(thinkingLevel);

	if (lower in AGY_MODEL_ALIASES) {
		const family = AGY_MODEL_ALIASES[lower as AgyAlias];
		const effort = requested
			? clampEffort(requested, family.efforts)
			: undefined;
		return effort ? { model: family.model, effort } : { model: family.model };
	}

	// `neon-high`: alias + rung. Matched before the pass-through so a typo'd rung
	// (`neon-turbo`) falls through to the CLI's error rather than being invented.
	for (const alias of AGY_MODEL_ALIAS_NAMES) {
		if (!lower.startsWith(`${alias}-`)) continue;
		const rung = lower.slice(alias.length + 1);
		if (!AGY_EFFORT_LADDER.includes(rung)) break;
		const family = AGY_MODEL_ALIASES[alias];
		return { model: `${family.model}-${clampEffort(rung, family.efforts)}` };
	}

	return requested ? { model: wanted, effort: requested } : { model: wanted };
}
