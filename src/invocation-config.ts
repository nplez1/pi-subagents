import { Type } from "@sinclair/typebox";
import { AGY_MODEL_ALIAS_NAMES, isAgyEnabled } from "./agy/model.js";
import { isFilePin } from "./agent-overrides.js";
import { CLAUDE_CODE_MODEL_ALIASES, isClaudeCodeEnabled } from "./claude-code/model.js";
import type { AgentConfig, IsolationMode, JoinMode, ThinkingLevel } from "./types.js";

/**
 * The model-facing `isolation` parameter, shared by the `Agent` tool and the
 * nested delegation tool so the two cannot drift.
 *
 * Shape matters more than wording here. As a single-value optional literal,
 * models that fill every optional parameter — the transcript on #231 shows one
 * emitting `resume: ""`, `schedule: ""` and `model: "default"` alongside it —
 * had only `"worktree"` available to fill it with, and kept spawning worktrees
 * across three turns while their own reasoning said to omit the field. Every
 * other optional parameter has an inert filler; this one did not. `"off"` is
 * listed first and described as the default so the harmless value is the
 * obvious one to reach for.
 *
 * The wording tracks Claude Code's own `isolation` parameter, whose phrasing
 * models have the most exposure to: one description on the union rather than
 * per-value ones, opening "Isolation mode.", then a sentence per value in
 * schema order, each with its caveats in a trailing parenthetical. Two clauses
 * are ours, because our shape is not theirs — `"off"` has no counterpart there
 * (their enum is `worktree | remote`, so both of their values do something),
 * and neither does the uncommitted-work warning, which is the specific trap
 * #231 fell into. Deliberately absent is any "only use a worktree when…"
 * restriction: Claude Code's `Agent` tool states the capability and stops, and
 * a second legal value is what lets a model decline one, not being told to.
 */
const isolationParamShape = {
  isolation: Type.Optional(
    Type.Union([Type.Literal("off"), Type.Literal("worktree")], {
      description:
        'Isolation mode. Default "off". "off" runs the agent in the current checkout, the same as omitting the field. "worktree" creates a temporary git worktree so the agent works on an isolated copy of the repo (a copy cannot see uncommitted or staged changes in the main checkout).',
    }),
  ),
};

/**
 * Build the `isolation` parameter for a tool schema, or nothing when the
 * project disabled worktrees (`worktreeIsolation: false`).
 *
 * Dropping the field beats accepting it and quietly downgrading. The setting is
 * for a project whose model passes `"worktree"` on *every* call, so a
 * per-result "isolation was disabled" note would be noise on every result and
 * would keep raising the salience of a capability that isn't there. With no
 * field there is nothing to pass, nothing to drop, and nothing to explain, at
 * zero LLM-context cost. The resolver gate and the `agent-manager` check still
 * cover the paths a schema can't reach: agent files, the scheduler, and
 * cross-extension RPC.
 *
 * Read once at tool registration — flipping the setting needs a new pi session
 * for the schema to change. (`schedulingEnabled` used to have the same contract;
 * it no longer touches a schema at all, since the `schedule` param it gated was
 * retired in favour of `manage_schedules`.)
 */
export function isolationParam(enabled: boolean): Partial<typeof isolationParamShape> {
  return enabled ? isolationParamShape : {};
}

interface AgentInvocationParams {
  model?: string;
  thinking?: string;
  run_in_background?: boolean;
  inherit_context?: boolean;
  isolated?: boolean;
  /**
   * Untyped on purpose. The tool schema builds this field conditionally and
   * spreads it, which erases TypeBox's literal inference to `unknown`. The
   * resolver below narrows by comparison rather than trusting the declaration,
   * which also makes it safe for the cross-extension RPC path, where options
   * arrive unvalidated.
   */
  isolation?: unknown;
}

interface ResolveOptions {
  /**
   * Whether worktree isolation is permitted at all. False when the project set
   * `worktreeIsolation: false`, which drops a requested worktree rather than
   * failing the call: the fail-loud precedent covers spawns that *cannot* work,
   * while this one is the user opting out, and throwing would break exactly the
   * calls the `"off"` value exists to tolerate. Defaults to allowed.
   */
  worktreeAllowed?: boolean;
  /**
   * What an unqualified spawn means — neither the call nor the agent file said.
   *
   * Top-level callers pass the `backgroundByDefault` setting (default `true`,
   * following Claude Code). Nested callers pass `false` unconditionally: a
   * detached child is killed by `abortOwnedChildren` when its parent settles
   * and has no notification path of its own, so backgrounding one loses its
   * work. Both call sites pass it explicitly; the `false` fallback only covers
   * a caller that supplies no options at all, which in-tree means tests.
   */
  defaultRunInBackground?: boolean;
}

export function resolveAgentInvocationConfig(
  agentConfig: AgentConfig | undefined,
  params: AgentInvocationParams,
  opts?: ResolveOptions,
): {
  modelInput?: string;
  modelFromParams: boolean;
  thinking?: ThinkingLevel;
  maxTurns?: number;
  inheritContext: boolean;
  runInBackground: boolean;
  isolated: boolean;
  isolation?: IsolationMode;
  /**
   * Caller parameters an agent file's frontmatter outranked, so the surfaces can
   * say "(asked X)" instead of presenting the effective value as the requested
   * one (#182). Populated only where both sides named something and they
   * disagree — a caller who asked for what they got was still honored.
   *
   * Turn limits come from agent frontmatter or project defaults, not caller
   * parameters, and are deliberately absent here: no surface renders a
   * requested-vs-effective turn limit.
   */
  overridden?: { thinking?: ThinkingLevel; model?: string };
} {
  // Precedence first, collapse second — reversing these loses the veto, since
  // an agent file's "off" only outranks a caller's "worktree" while it is still
  // a value. Everything downstream then sees "worktree" or nothing at all.
  const requested = agentConfig?.isolation ?? params.isolation;
  const isolation = requested === "worktree" && opts?.worktreeAllowed !== false ? "worktree" : undefined;

  // Model/thinking precedence, highest first:
  //
  //   1. A pin authored in an agent .md — the file is authoritative, by design.
  //   2. The caller's Agent({ model })/RPC option.
  //   3. The default configured via `/subagents` (subagents.json).
  //   4. The shipped default of an EMBEDDED agent — a model pinned in code
  //      rather than in a file. No built-in agent pins one today; the slot keeps
  //      a configured default able to re-point a shipped pin.
  //   5. Inherit the parent's model / thinking.
  //
  // Slot 4 sits below 3 so a user can re-point the extension's own shipped
  // default without ejecting the agent; slot 2 above both means the caller can
  // too. Only a pin authored in a FILE (slot 1) still outranks the caller — the
  // shipped default is itself a default, not authored configuration.
  // Slot 3 below 2 is what keeps the driving model able to override a configured
  // default, which is the whole point of a default rather than a pin.
  const filePin = agentConfig?.model != null && isFilePin(agentConfig);
  const fileThinkingPin = agentConfig?.thinking != null && isFilePin(agentConfig);
  const modelInput = (filePin ? agentConfig?.model : undefined)
    ?? params.model
    ?? agentConfig?.defaultModel
    ?? (!isFilePin(agentConfig) ? agentConfig?.model : undefined);
  const thinking = (fileThinkingPin ? agentConfig?.thinking : undefined)
    ?? params.thinking
    ?? agentConfig?.defaultThinking
    ?? (!isFilePin(agentConfig) ? agentConfig?.thinking : undefined);

  // Only a PIN the caller tried to outrank is worth disclosing. A configured
  // default is not a pin, so a caller beating it is not an override to report.
  const overriddenThinking = fileThinkingPin && params.thinking != null
    && agentConfig?.thinking !== params.thinking
    ? params.thinking as ThinkingLevel
    : undefined;
  const overriddenModel = filePin && params.model != null && agentConfig?.model !== params.model
    ? params.model
    : undefined;

  return {
    modelInput,
    modelFromParams: !filePin && params.model != null,
    thinking: thinking as ThinkingLevel | undefined,
    maxTurns: agentConfig?.maxTurns,
    inheritContext: agentConfig?.inheritContext ?? params.inherit_context ?? false,
    runInBackground: agentConfig?.runInBackground ?? params.run_in_background ?? opts?.defaultRunInBackground ?? false,
    isolated: agentConfig?.isolated ?? params.isolated ?? false,
    isolation,
    // Undefined rather than an empty object when nothing was overridden: callers
    // spread this into the invocation snapshot, and an always-present key would
    // put `requestedThinking: undefined` on every record.
    overridden: overriddenThinking || overriddenModel
      ? { thinking: overriddenThinking, model: overriddenModel }
      : undefined,
  };
}

export function resolveJoinMode(defaultJoinMode: JoinMode, runInBackground: boolean): JoinMode | undefined {
  return runInBackground ? defaultJoinMode : undefined;
}

/**
 * The external CLIs a model request can address, as `prefix/<alias|…>`, or "" when
 * both are switched off.
 *
 * Lives here because three parameter descriptions need it — the `Agent` tool, the
 * nested delegation tool and the scheduler — and the aliases come from the two
 * model modules rather than being retyped: the hand-written list had already
 * drifted (`claude/haiku` exists and was missing).
 */
export function externalModelPrefixes(cwd?: string): string {
  const external: string[] = [];
  if (isClaudeCodeEnabled(cwd)) {
    external.push(`\`claude/<${CLAUDE_CODE_MODEL_ALIASES.join("|")}>\` (Claude Code CLI)`);
  }
  if (isAgyEnabled(cwd)) {
    external.push(`\`agy/<${AGY_MODEL_ALIAS_NAMES.join("|")}>\` (Antigravity CLI)`);
  }
  return external.join(", ");
}

/**
 * The `model` parameter, for every place a caller can name one.
 *
 * It used to read only `"provider/modelId" or fuzzy name (e.g. "haiku", "sonnet")`.
 * That is true of every model pi serves and says nothing about `claude/*` or
 * `agy/*`, so "have Neon review this" gave the model no route to `agy/neon`: in a
 * recorded session it loaded the orchestration skill, took "have X review this" to
 * mean an Orca worker, and reached for the Antigravity app through orca-np instead
 * of spawning a subagent. The prefix IS the addressing scheme, so it is spelled
 * out here, where every spawn reads it.
 *
 * Two details that are easy to get wrong:
 *   - A switched-off backend is never named. The example sentence is gated on
 *     `agy` specifically, not on "some external backend is on" — advertising
 *     `agy/neon` on a machine that refuses it is the failure this text exists to
 *     prevent.
 *   - The string is fixed when the tool is registered, so a toggle takes effect on
 *     the next pi session. A refusal at spawn time still catches a stale one.
 *   - `cwd` decides which FILE answers the switch question, so callers pass the
 *     scoped one they already have (`context.configCwd` for nested spawns). Left
 *     implicit, a project `"agy": false` in `.pi/subagents.json` would be ignored
 *     and the text would advertise a backend that project just disabled.
 */
export function modelOverrideDescription(cwd?: string): string {
  const external = externalModelPrefixes(cwd);
  const accepts = 'Optional model override. Accepts "provider/modelId" or fuzzy name (e.g. "haiku", "sonnet").';
  if (!external) {
    return `${accepts} Omit to use the agent type's default.`;
  }
  const example = isAgyEnabled(cwd)
    ? ' "have Neon review this" means model `agy/neon`.'
    : "";
  return `${accepts} External CLIs are addressed by prefix: ${external}.${example} Omit to use the agent type's default.`;
}

/**
 * The same rule as `modelOverrideDescription`, said in the `SubagentWorkflow`
 * description's voice — the `agent()` `model` clause of that text.
 *
 * It is a function here, not a fixed string in `workflow/tool-description.ts`,
 * for the reasons above: the description is registered once, the prefix list has
 * to come from the two model modules rather than be retyped, and a backend that
 * is switched off must never be named. Until this existed the workflow
 * description advertised `agy/*` unconditionally, so a machine with
 * `"agy": false` was told to reach for a backend that would refuse the spawn.
 *
 * The example sentence is still gated on `agy` alone: `claude/*` has no bare-name
 * form to illustrate, and "have Neon review this" is the phrasing the directive
 * it was written for uses.
 */
export function workflowModelSpec(cwd?: string): string {
  const external = externalModelPrefixes(cwd);
  if (!external) return 'a provider model ("provider/modelId")';
  const example = isAgyEnabled(cwd)
    ? '; "have Neon review this" means `agy/neon`'
    : "";
  return `a provider model ("provider/modelId") or an external CLI by prefix: ${external}${example}`;
}
