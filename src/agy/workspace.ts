/**
 * agy/workspace.ts — the throwaway Antigravity workspace a run is given.
 *
 * The `agy` CLI has no flag for a system prompt, and none for telling a running
 * agent something new. What it has is a workspace: a folder whose `AGENTS.md`
 * carries a run's instructions and whose `.agents/` carries hook configuration,
 * and `--add-dir` makes a folder one. So each run materialises a small temp
 * directory:
 *
 *   <tmp>/pi-subagents-agy-<run>/AGENTS.md               the instructions
 *   <tmp>/pi-subagents-agy-<run>/.agents/hooks.json      the steer hook
 *   <tmp>/pi-subagents-agy-<run>/.agents/pi-steer.sh     claims a pending steer
 *   <tmp>/pi-subagents-agy-<run>/.agents/pi-steer.json   the steer itself
 *
 * and passes `--add-dir <tmp>/pi-subagents-agy-<run>`. Probed on 1.5.20: a context
 * file in an ADDED directory is discovered (the run's cwd was elsewhere and the
 * instruction was obeyed), the working directory is unaffected, and a
 * `PreInvocation` hook's `injectSteps` reaches the model mid-run.
 *
 * ## Why `AGENTS.md` and not a Custom Agent
 *
 * `.agents/agents/<name>.md` plus `--agent <name>` is the obvious way to set a
 * prompt, and this module used it first. It is also, from 1.5.17, four times the
 * quota: a session started through `.agents/agents/*`, a plugin agent or their
 * subagents is billed as a custom-agent request at 4.00x per token across both the
 * 5-hour and weekly windows (google-antigravity/antigravity-cli#1890, closed
 * "intentional, not a regression"). The default agent is unchanged, and Google's
 * guidance for keeping standard consumption is to carry instructions in
 * `AGENTS.md`, `GEMINI.md` or skills rather than in an agent file.
 *
 * Two consequences are not obvious:
 *
 *   - A context file is read on EVERY run, where a custom agent's prompt was fixed
 *     into the conversation when it was created. A resume therefore has to
 *     re-supply it (probed: a conversation obeyed `AGENTS.md`, and the same
 *     conversation without the file answered from its own judgement), which is why
 *     the sidecar carries the text — see `AgySessionSidecar.systemPrompt`.
 *   - The default agent ships a larger prompt than a generated one (probed: 10.5k
 *     input tokens against 3.7k), so a run sends more tokens but pays 1x for each
 *     of them rather than 4x.
 *
 * The enforced `tools:` list went with the agent file, since that frontmatter WAS
 * the boundary. What remains is advisory: the runner appends a `## Tool policy`
 * section to the file (see `buildAgentsMd`), an instruction to the model rather
 * than a capability limit.
 *
 * Why a temp directory rather than the user's project or their global
 * `~/.gemini/config/`: discovery is real configuration. An agent file dropped in
 * the project would show up in the user's own `agy` sessions and in their IDE, and
 * one in the global config would show up in every project they open. A run's
 * instructions must not become a permanent part of someone's Antigravity install.
 *
 * The price is that the directory is a workspace folder for the life of the run,
 * so the agent can see and write there — which is also why it is created under the
 * system temp root, removed in a `finally`, and named after the run.
 */

import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Prefix of every directory this module creates, so cleanup can be recognised. */
const WORKSPACE_PREFIX = "pi-subagents-agy-";

/** Overridable so tests (and a locked-down `/tmp`) can choose the parent. */
export function agyWorkspaceRoot(): string {
	return process.env.PI_SUBAGENTS_AGY_WORKSPACE_ROOT?.trim() || tmpdir();
}

/** A materialised workspace, and the directory `--add-dir` has to name. */
export interface AgyWorkspace {
	/** Passed to the CLI as `--add-dir`. */
	dir: string;
	/**
	 * Hand the agent an instruction at its next model call.
	 *
	 * Writes the payload the `PreInvocation` hook prints; the hook CLAIMS it
	 * (`mv`), so one write reaching the CLI means exactly one injection. A second
	 * message written before the first is claimed replaces it, which is why the
	 * runner serialises: one in flight, the rest queued.
	 */
	writeSteer(message: string): void;
	/** Remove the directory. Safe to call twice, and safe on a partial write. */
	cleanup(): void;
}

/**
 * The `PreInvocation` hook script that delivers a pending steer.
 *
 * `PreInvocation` fires before every model call, which is the earliest moment a
 * running turn can be told anything — an instruction written while a tool is in
 * flight is therefore seen as soon as that tool finishes, which is exactly the
 * "interrupt after the current tool execution" contract `steer_subagent`
 * documents (probed: a `sleep 14` tool, a steer written 5 s in, and the model
 * obeyed it instead of its original next step).
 *
 * The payload is CLAIMED with `mv`, a rename, so it can be injected exactly once.
 * Without that the payload was re-injected before every subsequent model call and
 * the same answer came back three times over (probed) — a static `cat` cannot
 * distinguish "the model has not seen this yet" from "it has".
 *
 * The `else` branch is the normal case, not an error: most invocations have no
 * steer waiting, and the CLI needs a well-formed answer either way.
 */
const STEER_SCRIPT = `#!/bin/sh
# Inject the pending instruction at most once; print the no-op payload otherwise.
if mv pi-steer.json pi-steer.delivered.$$ 2>/dev/null; then
  cat pi-steer.delivered.$$
  rm -f pi-steer.delivered.$$
else
  printf '{"injectSteps":[]}'
fi
`;

/** How the hook is invoked. The hook's cwd is the folder holding hooks.json. */
const STEER_HOOK_COMMAND = "sh pi-steer.sh";

/**
 * The `hooks.json` a run is given: the steer channel.
 *
 * One handler, and no matcher — `PreInvocation` runs before every model call, which
 * is the earliest moment a running turn can be told anything.
 *
 * The command is POSIX shell (`sh`, `mv`, `cat`), which is where `agy`'s print mode
 * and this backend's test matrix live; a Windows install runs hooks with `cmd /c`
 * and would find neither, so on Windows steering is inert. That is stated in the
 * README rather than papered over. The tool policy does NOT depend on this: it is
 * the agent file's `tools:` list, which is platform-neutral.
 */
function hooksJson(): string {
	return JSON.stringify(
		{
			"pi-subagents-steer": {
				PreInvocation: [
					{ type: "command", command: STEER_HOOK_COMMAND, timeout: 5 },
				],
			},
		},
		null,
		2,
	);
}

/** The `injectSteps` payload that carries a steer to the next model call. */
function steerPayload(message: string): string {
	return JSON.stringify({
		injectSteps: [{ systemMessage: { systemMessage: message } }],
	});
}

/**
 * Materialise a run's workspace.
 *
 * `systemPrompt` omitted means "do not write an agent file" — the resume path,
 * where the conversation already carries the prompt it was created with and
 * re-sending one would replace instructions the CLI is deliberately preserving.
 * Everything else is written either way: the steer channel and the tool policy are
 * per-invocation, so a continuation that dropped them would lose steering and hand
 * a restricted agent back the full tool set.
 */
export function createAgyWorkspace(args: {
	/** Run id, used for the directory and the agent name so neither can collide. */
	runId: string;
	/** The run's instructions, written as the workspace's `AGENTS.md`. */
	systemPrompt?: string;
}): AgyWorkspace {
	const dir = join(agyWorkspaceRoot(), `${WORKSPACE_PREFIX}${args.runId}`);
	const agentsDir = join(dir, ".agents");
	const cleanup = () => {
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			// A leftover temp directory is not a run failure; the OS reclaims it.
		}
	};

	let steerWrites = 0;
	const writeSteer = (message: string): void => {
		// Write-then-rename, because the hook's `mv` may land between the two system
		// calls of a plain `writeFileSync` — truncate-then-write is not atomic, and a
		// hook that read half a payload would hand the CLI invalid JSON.
		const target = join(agentsDir, "pi-steer.json");
		const staging = join(
			agentsDir,
			`.pi-steer.${process.pid}.${++steerWrites}.json`,
		);
		writeFileSync(staging, steerPayload(message), "utf-8");
		renameSync(staging, target);
	};

	try {
		mkdirSync(agentsDir, { recursive: true });

		writeFileSync(join(agentsDir, "pi-steer.sh"), STEER_SCRIPT, "utf-8");
		writeFileSync(join(agentsDir, "hooks.json"), hooksJson(), "utf-8");

		// The instructions as a context file, NOT a Custom Agent: an agent file plus
		// `--agent` costs 4x the quota per token from 1.5.17 (see the header).
		if (args.systemPrompt !== undefined) {
			writeFileSync(join(dir, "AGENTS.md"), args.systemPrompt, "utf-8");
		}

		return { dir, writeSteer, cleanup };
	} catch (error) {
		cleanup();
		throw error;
	}
}

/**
 * Whether a directory is one this module created.
 *
 * A run killed hard enough to skip its `finally` leaves its workspace behind. That
 * is accepted rather than swept: the OS reclaims `/tmp`, the directory is named so
 * a human can recognise it, and a startup sweep would have to guess how long a
 * sibling pi process's run might last before deciding it is garbage.
 */
export function isAgyWorkspaceDir(path: string): boolean {
	return path.startsWith(join(agyWorkspaceRoot(), WORKSPACE_PREFIX));
}
