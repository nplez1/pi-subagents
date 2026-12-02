/**
 * model-scope.ts — `scopeModels` policy, shared by the top-level Agent tool and
 * the nested delegation tools so a nested spawn can't escape the allowlist the
 * top-level path enforces.
 *
 * State lives here (rather than in an index.ts closure) for the same reason
 * `disableDefaults` lives in agent-types.ts: both entry points need it.
 */

import { isAgyModel } from "./agy/model.js";
import { isClaudeCodeModel } from "./claude-code/model.js";
import { isModelInScope, type ModelRegistryRef, readEnabledModels, resolveEnabledModels } from "./enabled-models.js";

/**
 * Whether `enabledModels` opts an external backend in.
 *
 * Matching is the same exact, case-insensitive `provider/spec` form the rest of
 * the allowlist uses, plus a `<provider>/*` wildcard for "any model of this
 * backend" — the spec after the prefix is resolved by the CLI, so there is no
 * registry list to enumerate and picking one spelling per model release would go
 * stale.
 */
function isBackendSpecAllowed(
  model: { provider: string; id: string },
  patterns: string[] | undefined,
): boolean {
  if (!patterns) return false;
  const wanted = model.id.toLowerCase();
  const prefix = `${model.provider.toLowerCase()}/`;
  return patterns.some(pattern => {
    const trimmed = pattern?.trim().toLowerCase();
    if (!trimmed?.startsWith(prefix)) return false;
    const spec = trimmed.slice(prefix.length);
    return spec === "*" || spec === wanted;
  });
}

/** Message for a backend spec the allowlist does not carry, naming the fix. */
function backendOptInHint(provider: string, label: string, example: string): string {
  return [
    `${label} models are gated by the same \`enabledModels\` list. Add the`,
    `backend there to allow it, e.g. "${provider}/${example}" — or "${provider}/*" for any`,
    `${label} model.`,
  ].join(" ");
}

/**
 * When enabled, subagent model choices are validated against `enabledModels`
 * from pi's settings — both global `<agentDir>/settings.json` and project-local
 * `<cwd>/.pi/settings.json` (project overrides global). Off by default; opt-in
 * via `/subagents → Settings`. See the SubagentsSettings.scopeModels docstring for
 * the hard-error vs warn-and-proceed policy and its rationale.
 */
let scopeModelsEnabled = false;

export function isScopeModelsEnabled(): boolean { return scopeModelsEnabled; }
export function setScopeModelsEnabled(enabled: boolean): void { scopeModelsEnabled = enabled; }

export type ModelScopeVerdict =
  /** In scope, or nothing to validate against (feature off / no allowlist). */
  | { kind: "ok" }
  /** Caller-supplied out-of-scope choice — refuse the spawn with this message. */
  | { kind: "error"; message: string }
  /** Frontmatter-pinned or parent-inherited — proceed, but tell the user. */
  | { kind: "warn"; message: string };

/**
 * Check the effective resolved model against the user's enabledModels list.
 *
 * scopeModels guards against *runtime* LLM choices, not user-level config:
 *   - Caller-supplied out-of-scope → hard error (the orchestrator made an explicit
 *     out-of-scope choice; surface it so it picks differently).
 *   - Frontmatter-pinned or parent-inherited out-of-scope → warn but proceed (the
 *     user authored/installed this agent or chose the parent's model; trust it).
 */
export function checkModelScope(args: {
  model: { provider: string; id: string } | undefined;
  cwd: string;
  modelRegistry: ModelRegistryRef;
  /** True when the model came from the tool call rather than frontmatter. */
  callerSupplied: boolean;
  /** Display name used in the warning toast. */
  agentLabel: string;
  /** The raw `model:` input, when there was one. */
  modelInput?: string;
}): ModelScopeVerdict {
  const { model, cwd, modelRegistry, callerSupplied, agentLabel, modelInput } = args;
  if (!model) return { kind: "ok" };

  // `claude/*` and `agy/*` select an execution BACKEND rather than a model pi
  // serves, so neither can resolve through `enabledModels` — that list holds
  // provider/modelId pairs pi can actually reach, and `resolveEnabledModels` drops
  // anything it cannot find in the registry. The allowlist therefore cannot
  // *describe* such a spec, and applying it as written would reject every spawn
  // through either backend.
  //
  // What it can still do is gate the backend, which matters because the model can
  // be chosen by the LLM through the Agent tool's `model` parameter: without a
  // gate, `model: claude/opus` would be a way around a scope the user switched on
  // deliberately — and the CLI it spawns runs with permissions bypassed. So a
  // `claude/…` or `agy/…` entry (or the `<provider>/*` wildcard) in the same list
  // is how the user opts that backend in. Scope enforcement off means no gate at
  // all, exactly as it does for every other model.
  const backend = isClaudeCodeModel(model)
    ? { provider: "claude", label: "Claude Code", example: "sonnet" }
    : isAgyModel(model)
      ? { provider: "agy", label: "Antigravity", example: "neon" }
      : undefined;
  if (backend) {
    if (!scopeModelsEnabled) return { kind: "ok" };
    if (isBackendSpecAllowed(model, readEnabledModels(cwd))) return { kind: "ok" };
    const list = backendOptInHint(backend.provider, backend.label, backend.example);
    if (callerSupplied) {
      return {
        kind: "error",
        message: `Model not in scope: "${modelInput ?? model.id}".\n\n${list}`,
      };
    }
    return {
      kind: "warn",
      message: `Agent "${agentLabel}" using out-of-scope model "${modelInput ?? model.id}"`,
    };
  }

  if (!scopeModelsEnabled) return { kind: "ok" };

  const allowed = resolveEnabledModels(readEnabledModels(cwd), modelRegistry, cwd);
  if (!allowed || isModelInScope(model, allowed)) return { kind: "ok" };

  if (callerSupplied) {
    const list = [...allowed].sort().map(m => `  ${m}`).join("\n");
    return {
      kind: "error",
      message: `Model not in scope: "${modelInput}".\n\nAllowed models (from enabledModels):\n${list}`,
    };
  }
  const modelLabel = modelInput ?? `${model.provider}/${model.id}`;
  return {
    kind: "warn",
    message: `Agent "${agentLabel}" using out-of-scope model "${modelLabel}"`,
  };
}
