# @tintinweb/pi-subagents

A [pi](https://pi.dev) extension that brings **Claude Code-style autonomous sub-agents and workflow orchestration** to pi. Spawn specialized agents that run in isolated sessions — each with its own tools, system prompt, model, and thinking level. Run them in the background (the default) or block on them, steer them mid-run, resume completed sessions, and define your own custom agent types. When the orchestration shouldn't be improvised, hand a deterministic JavaScript script to the `SubagentWorkflow` tool — `agent()`, `parallel()`, `pipeline()` — and scripts written for Claude Code's `Workflow` tool run here unchanged.

<img width="600" alt="pi-subagents screenshot" src="https://github.com/tintinweb/pi-subagents/raw/master/media/screenshot.png" />


https://github.com/user-attachments/assets/8685261b-9338-4fea-8dfe-1c590d5df543

<img width="600" alt="pi-color-badges-white" src="https://github.com/user-attachments/assets/555dcae4-333e-4ff0-b420-7b3369c018a4" />


## Features

- **Claude Code look & feel** — same tool names, calling conventions, and UI patterns (`Agent`, `get_subagent_result`, `steer_subagent`) — feels native
- **Two external backends** — `claude/*` runs a subagent on the Claude Code CLI, `agy/*` on Google's Antigravity CLI (`agy`). Same widget, viewer, transcript and accounting as any other subagent; see [Claude Code backend](#claude-code-backend) and [Antigravity backend](#antigravity-backend)
- **Parallel background agents** — spawn multiple agents that run concurrently with automatic queuing (configurable concurrency limit, default 10) and immediate individual completion notifications
- **Live fleet view** — persistent below-editor view with animated spinners, live tool activity, context utilization, and colored status icons. Configurable via `/subagents → Settings → Widget`: `all` (every agent), `background` (default — hides foreground runs, which already render inline as the `Agent` tool result), or `off`
- **FleetView** — Claude Code-style navigable list of the running subagents, drawn by that same below-editor view. Press `↓` (or `←`) at an empty prompt and the live data becomes selectable in place — heading, rows and indentation are unchanged, the cursor just appears on the already-visible rows; `↑`/`↓` move it, `Enter` opens the selected agent's live, auto-updating conversation, and `Esc` returns to the idle live view. Finished agents linger briefly before dropping out, and a viewer stays open through completion so you can read the final output. Turn navigation off via `/subagents → Settings → Fleet view` (the live tree stays; use `/subagents → Settings → Widget` to choose which agents it shows)
- **Conversation viewer** — select any agent in `/subagents` → Running agents to open a live-scrolling overlay of its full conversation (auto-follows new content, scroll up to pause — with the mouse wheel or `PgUp`/`PgDn`). It fills 90% of the screen and keeps pi's own editor at the bottom, focused from the moment it opens, so steering is typing a message and pressing `Enter` — there is no mode to enter or leave. A second footer row carries the agent's model, cost and context usage, where the header keeps the run's name, duration and tool count. Because the editor owns the keyboard, the overlay's own actions are `Ctrl+T` to expand or collapse all tool/bash output, `Ctrl+X` (then `Ctrl+X` again to confirm) to stop a still-running agent — both work for background agents too — and `Esc` to close; the arrows belong to the message being typed, as they do in the main chat. **Clicking a tool or bash block expands just that one, exactly as it does in the main chat** (tool results, thinking blocks and summaries all carry the main chat's click regions); the wheel scrolls. Assistant text renders as Markdown and tool calls render with pi's own built-in styling (read headers, edit diffs, `$ command` blocks), because the overlay uses the same transcript components as the main chat
- **Custom agent types** — define agents in `.pi/agents/<name>.md` or `.agents/agents/<name>.md` (project) or globally, with YAML frontmatter: custom system prompts, model selection, thinking levels, tool restrictions, and Claude Code-compatible colored name badges
- **Nested subagents** — opt-in, default-off delegation: a custom agent that sets `allowed_subagents` gets its own ownership-scoped `Agent`, `get_subagent_result`, and `steer_subagent` tools, depth-capped from the main session (default 2). It can control only its own children, they are stopped when it finishes, and their transcripts and token spend roll up to it. The allowlist is a privilege boundary — a child runs with its own tools, so pick it as carefully as `tools:` itself
- **Agent mentions** — subagents are first-class: type `@explore also check the RPC path` at the prompt and it goes to that agent instead of the main model, without a word of it entering the chat. One syntax covers the whole lifecycle — message it while it runs, resume it once it has finished, reopen its session from disk long after that, or start it if it never ran. Mentioning an agent that isn't running spawns it through an off-screen clone of the conversation, so it gets Claude Code's context-written prompt and a real `Agent` tool call without a word of it reaching the chat; `direct` mode starts it here from your text instead, with no model call at all. The orchestrator can `name` an agent so you address it as `@auth-audit`, and handles work in `steer_subagent`/`get_subagent_result` too. `@` completes live agents, resumable ones, and startable types alongside pi's file completion; `@main` forces text back to the main model. Toggle via `/subagents → Settings → Agent mentions`
- **Scripted workflows** — a `SubagentWorkflow` tool that runs a deterministic JavaScript script orchestrating many subagents: `agent()`, `parallel()`, `pipeline()`, `phase()`, `log()` and `args`, with a pure-literal `meta` block declaring the phases. `pipeline()` has no barrier between stages, so one item can be in a later stage while another is still in the first — unlike `parallel()`, which idles every fast agent until the slowest finishes. Runs in the background with a live card, inspectable via `/subagents → Workflows` or by selecting the run in FleetView. `agent()` also takes `gate: "npm test"` to verify a child by running a command (inside its worktree, when isolated) rather than asking another model, and `resume: "<label>"` to continue a child instead of re-paying its context. Scripts run in a `node:vm` sandbox on a worker thread where `Date.now()`, `Math.random()` and `eval` throw. On by default, but it stands down for company: if another extension already provides a `Workflow` or `SubagentWorkflow` tool, this one warns and disables itself for the session rather than offering the model two orchestrators. Pin it either way with `"workflowsEnabled"` in `subagents.json` or `/subagents → Settings → Workflows`. A script written for Claude Code's `Workflow` tool runs here unchanged: same globals, `schema` returns a validated object exactly as it does there, `budget` is present and always reports no token target (pi has no such directive) so its `budget.total`-guarded patterns still take the branch they were written for, and nested `workflow()` composes saved workflows one level deep. **[Full guide](https://github.com/tintinweb/pi-subagents/blob/master/docs/workflows.md)**
- **Mid-run steering** — inject messages into running agents to redirect their work without restarting
- **Session resume** — pick up where an agent left off, preserving full conversation context. Resumes detached by default and notifies you on completion, just like a fresh spawn; pass `run_in_background: false` to block and get the result inline
- **Graceful turn limits** — agents get a "wrap up" warning before hard abort, producing clean partial results instead of cut-off output
- **Case-insensitive agent types** — `"explore"`, `"Explore"`, `"EXPLORE"` all work. A type that doesn't resolve to exactly one *enabled* agent — unknown, disabled, or ambiguous between two agents differing only by case — falls back to general-purpose with a note, or is refused outright under [`fallbackSubagent: none`](#persistent-settings)
- **Fuzzy model selection** — specify models by name (`"haiku"`, `"sonnet"`) instead of full IDs, with automatic filtering to only available/configured models
- **Context inheritance** — optionally fork the parent conversation into a sub-agent so it knows what's been discussed
- **Persistent agent memory** — three scopes (project, local, user) with automatic read-only fallback for agents without write tools
- **Git worktree isolation** — run agents in isolated repo copies; changes auto-committed to branches on completion
- **Skill preloading** — inject named skills into agent system prompts, discovered from `.pi/skills/`, `.agents/skills/`, and global locations (Pi-standard `<name>/SKILL.md` directory layout supported)
- **Tool denylist** — block specific tools via `disallowed_tools` frontmatter
- **Styled completion notifications** — background agent results render as themed, compact notification boxes (icon, stats, result preview) instead of raw XML. Expandable to show full output. Each agent is notified as soon as it finishes
- **Event bus** — lifecycle events (`subagents:created`, `started`, `completed`, `failed`, `steered`, `compacted`) emitted via `pi.events`, enabling other extensions to react to sub-agent activity
- **Cross-extension RPC** — other pi extensions can spawn, stop, and join subagents via the `pi.events` event bus (`subagents:rpc:ping`, `subagents:rpc:spawn`, `subagents:rpc:stop`, `subagents:rpc:consume`). Standardized reply envelopes with protocol versioning. Emits `subagents:ready` on session start. **[Full reference](https://github.com/tintinweb/pi-subagents/blob/master/docs/rpc.md)**
- **Manage schedules** — the `manage_schedules` tool creates, lists, inspects, re-times, pauses, resumes, fires and cancels recurring or delayed work: `create` / `list` / `get` / `update` / `run` / `pause` / `resume` / `cancel` / `pause_all` / `cancel_all`. A job is either a cold subagent job (fresh agent per fire, cron / interval / one-shot, PID-locked session-scoped persistence) or a live loop owned by pi-config's `/loop` (each fire re-enters the conversation), and every verb works on both. It is the only scheduling door the model has — the `Agent` tool's old `schedule` param is gone
- **Model scope enforcement** — opt-in validation that subagent model choices stay within your pi `enabledModels` allowlist (sourced from `/scoped-models`, with both global and project-local pi settings honored). Caller-supplied out-of-scope → hard error to orchestrator; frontmatter-pinned out-of-scope → warning + runs anyway (frontmatter authoritative). Toggle via `/subagents → Settings → Scope models`

## Install

```bash
pi install npm:@tintinweb/pi-subagents
```

Or load directly for development:

```bash
pi -e ./src/index.ts
```

Requires pi **0.84.0 or newer**: the [`SubagentWorkflow`](#subagentworkflow) tool builds on `constrainedSampling` (pi 0.82.0) and pi-tui's `stripTerminalSequences` (0.84.0). The `peerDependencies` range declares it, so npm flags an older pi at install time.

### Other hosts

This extension is developed and tested against [pi](https://pi.dev).

Third-party adapters report running it elsewhere. These are maintained independently of this project: not tested here, not covered by our CI, and compatibility may break with any release.

- **DeepSeek Harness (`dsh`)** — via an adapter that maps pi's host API onto native DSH agents. Details and reports: [#258](https://github.com/tintinweb/pi-subagents/issues/258)

## Quick Start

The parent agent spawns sub-agents using the `Agent` tool:

```
Agent({
  subagent_type: "Explore",
  prompt: "Find all files that handle authentication",
  description: "Find auth files",
  run_in_background: true,
})
```

Agents run in the background by default: the call returns an ID immediately and notifies you on completion, carrying a preview of the result (use `get_subagent_result` for the full text). Pass `run_in_background: false` to block until the agent finishes and get its full output inline.

### Scheduling

One tool, `manage_schedules`, and one verb per intent — nothing about scheduled work needs a
command typed by a human:

| action | what it does |
| --- | --- |
| `create` | arm a job: `schedule` + `prompt`, plus `backend` (`cold` by default, `live` for a loop that re-enters this conversation), the bounds `maxRuns` / `until`, `pauseAfterFailures`, and for cold `timezone` |
| `preview` | the next fire times a `schedule` would produce in a home, bounds applied — nothing is armed, and anything `create` would refuse is reported instead |
| `list` | every job in the session, both homes, with cadence, next run (with the local clock time), run count, paused state, bounds, skipped slots, agent and prompt |
| `get` | one job by id — its `list` row, its failure policy, and its last 10 fires with outcome, lateness and the head of what each one answered |
| `update` | change the cadence, the prompt, the name, the agent type, the model, the thinking level, the turn cap, the bounds (`maxRuns`, `until`, `timezone`) or `pauseAfterFailures`. Re-sending values the job already has succeeds with nothing changed |
| `run` | fire it now, leaving its own schedule armed |
| `pause` | keep the job and its history, but arm nothing |
| `resume` | let it fire on its own cadence again (use `run` to fire it now) |
| `cancel` | remove it for good |
| `pause_all` | hold every job in the session without listing them first, optionally narrowed with `backend` |
| `cancel_all` | remove every job in the session, optionally narrowed with `backend` |

```
manage_schedules({
  action: "create",
  schedule: "25m",
  prompt: "Reply exactly: Still alive.",
})

manage_schedules({ action: "preview", schedule: "0 0 9 * * 1", timezone: "America/Los_Angeles" })
manage_schedules({ action: "list" })
manage_schedules({ action: "get", id: "V1StGXR8" })
manage_schedules({ action: "update", id: "V1StGXR8", schedule: "1h" })
manage_schedules({ action: "cancel", id: "V1StGXR8" })
manage_schedules({ action: "cancel_all", backend: "cold" })
```

The full contract — grammar per home, when a fire really happens, what survives what, every bound and
limit — is in [`docs/scheduling.md`](docs/scheduling.md).

Schedule formats — the interval forms work in both homes (a live loop floors them at one minute), a
live loop also takes a one-shot, and only cron is cold-only:

- **Interval** — `"30s"`, `"5m"`, `"1h"`, `"2d"`. Fires repeatedly at that interval.
- **Cron** — cold only. 6-field (`second minute hour day-of-month month day-of-week`), e.g. `"0 0 9 * * 1"` for 9am every Monday, `"0 */15 * * * *"` for every 15 minutes. Read in the job's own `timezone`.
- **One-shot relative** — `"+10m"`, `"+2h"`, `"+1d"`. Fires once at that future time.
- **One-shot absolute** — full ISO timestamp, e.g. `"2026-12-25T09:00:00.000Z"`. Converted to an instant
  once, at create; one written without an offset is read in this machine's zone at that moment.

A live loop refuses cron by name rather than rounding it into something else: a wall-clock
expression spanning days would fire into a transcript nobody is watching, and the cold home already
serves that shape properly. A one-shot live loop is the shape that was missing from that home — "in
an hour, follow up here, in this conversation" previously had to go cold, where the fire arrives in a
different conversation.

Two execution homes, chosen with `backend` at create time and tagged `[cold]` / `[live]` in every
listing:

- **`cold` (default)** — a row in this extension's scheduler. Each fire spawns a fresh subagent, so
  nothing is added to the conversation, and the result arrives through the same immediate
  `subagent-notification` delivery as a manually-spawned background agent. The fire has no scheduling
  tools of its own, so a job cannot cancel or re-time itself — that stays with the caller.
- **`live`** — a loop in `/loop`'s own table (pi-config). Each fire re-enters **this** conversation
  with its model and tools intact, and pays for the transcript every time. That extension refuses a
  live job cleanly, naming `/loop`, when it is not loaded.

Schedules are **session-scoped**: they reset on `/new` and restore on `/resume`, and nothing outlives
the session. Storage at `<cwd>/.pi/subagent-schedules/<sessionId>.json` with PID-based file locking
for cross-instance safety; `/subagents → Scheduled jobs` is the interactive view of the cold ones.

**Disable the scheduler**: `/subagents → Settings → Scheduling → disabled` stops the scheduler, hides the
menu entry, and makes `manage_schedules` refuse to create or re-time a cold job. `list`, `cancel`,
`pause` and `resume` keep working through the scheduler's own store, so a model can still see and clear
what is held there — the store outlives the scheduler, and answering "nothing scheduled" while the
user's jobs sit on disk is worse than useless. Turning it back on binds a scheduler immediately; live
loops (`/loop`) are unaffected throughout, because they are not this extension's.

Behaviour worth knowing:
- A cold fire runs in the background and bypasses the `maxConcurrent` queue, so a 5-minute interval
  cannot be deferred behind long-running manual agents.
- **A fire that is still running is skipped, not stacked.** Scheduled fires bypass the concurrency
  queue by design, so an interval shorter than a run would otherwise put several subagents on one
  prompt at once. The guard spans the child's run, not just its start.
- **A repeating job can be given a bound**: `maxRuns` (stop after N fires) and/or `until` (stop at an
  instant), on create or update, and both clearable (`maxRuns: 0`, empty `until`) — "keep going" is a
  real request, and forcing a cancel-and-recreate would lose the id and the history. A bound reached
  by a fire is applied by that fire rather than noticed by a later tick, so the row is already
  disabled when the caller looks. Without one, a job repeats until someone remembers to cancel it.
- **A cron expression records the zone it is read in.** Left implicit it followed the machine that
  armed it, so "9am Monday" moved with a laptop and slipped by an hour across a DST change. The zone
  is taken from `timezone` or defaulted to this machine's resolved zone and written down explicitly;
  an unknown zone is refused by name, and a zone on an interval or one-shot schedule is refused
  rather than dropped, because it could only ever be a field nothing reads.
- `run` on a cold job keeps its timer armed (`also run now`, not `instead`), refuses while a previous
  fire of that job is still running, and reports a fire that failed synchronously as a failure rather
  than as a run that started.
- Editing a prompt, name or model does not re-arm the timer, so a typo fix cannot move a 25-minute
  job's schedule. Changing the cadence or the paused state does.
- A one-shot that has fired is `done`, not `paused`: it cannot be resumed, and `list` says so rather
  than inviting a resume that would silently fail.
- Every job records its last fire's outcome, so a job failing every time is not indistinguishable from
  a healthy one in `list` or `get`.
- A cold switch that is off does not hide its jobs: they stay listed, cancellable, and inert until the
  user turns scheduling back on.
- A paused job's timer is disarmed and its row and history stay; resuming re-arms its cadence (the next
  fire is one interval out) — `run` is the verb for "now", in both homes.
- **Missed slots are counted, never replayed.** Node timers stop while the machine sleeps, so a 2-hourly
  job on a laptop asleep overnight fires once, hours late. That fire records how late it was and how
  many slots it stood in for, and `list` carries the running `skipped` total, so a quiet night is
  distinguishable from a broken job. A tick skipped because the last fire is still running counts too.
- **A job that keeps failing pauses itself.** After `pauseAfterFailures` failed fires in a row (default
  3, `0` never) it is paused with the reason in `list`, rather than spending tokens on every fire. Its
  history stays for `get`; `resume` resets the count.
- Each store directory writes its own `.gitignore`, so per-session state never reaches a commit in the
  repository pi happens to be running in.
- **Headless `pi -p` doesn't wait for scheduled subagents.**

## UI

The extension renders a persistent live view **below the editor** showing active agents. By default it shows background runs only (`widgetMode: background`) — foreground agents already render inline as the `Agent` tool result, so the view would otherwise double-render them. Switch to `all` (every agent) or `off` (show none) via `/subagents → Settings → Widget`:

```
● Agents
├─ ⠹ Agent  Refactor auth module · ↻5≤30 · 62% · 12.3s
│    ⎿  editing 2 files…
├─ ⠹ Explore  Find auth files · ↻3 · 8% · 4.1s
│    ⎿  searching…
├─ ⠹ Agent  Long-running task · ↻42 · 84% (⇊2) · 2m17s
│    ⎿  reading…
└─ 2 queued
```

The context field is annotated with two optional signals inside parens:
- **`NN%`** — context-window utilization (color-coded: <70% dim, 70–85% warning, ≥85% error). Omitted when the model has no declared `contextWindow`, or briefly right after compaction.
- **`⇊N`** — number of times the session has compacted, when > 0. Stays dim; the percent's color carries urgency.

### FleetView

The live view and the navigable FleetView are the same surface. Idle, it draws the live tree below the editor; press `↓` (or `←`) at an empty prompt and it becomes selectable *in place* — the heading, rows and indentation are unchanged, the view just appends a hint to the heading and swaps a row's 2-space indent for a `❯` cursor, so the selection is on the data you were already looking at:

```
  ● Agents   ↑↓ select · enter view · esc back
❯ ├─ ⠹ general-purpose  Refactor auth module · ↻5 · 62% · 12s
  │    ⎿  editing 2 files…
  ├─ ⠹ explore          Find auth files · ↻3 · 8% · 4s
  │    ⎿  searching…
  └─ ◦ 2 queued
```

`↑`/`↓` move the cursor, `Enter` opens the selected agent's live conversation overlay (it auto-updates as the agent works), and `↑` above the top row or `Esc` returns to the idle live view. There is no `main` row: the prompt is always just `Esc` away, so the heading stays `● Agents` throughout. The cursor is anchored to the row's id, not its position, so a row settling or dropping out under it cannot slide the selection onto a different agent. Rows are windowed to a dozen lines with `↑`/`↓ N more` indicators; the selected row stays visible.

Running [workflows](#subagentworkflow) appear as a single `workflow` row above the agents, carrying their agent counts in place of a description. `Enter` on one opens the same inspector `/subagents → Workflows` does, rather than a conversation overlay. A run's own agents are *not* listed separately — they belong to the run, which reports for them, so they are filtered out of the fleet view, the `/subagents` menus and `@handle` resolution exactly as nested children are. They are also outside the `maxConcurrent` pool: the run has its own concurrency cap, and routing a fan-out through the session pool as well would let one workflow starve everything else. Running agents come first (earliest-launched first), followed by recently-finished ones, which linger for a few seconds before dropping out. Only agents with a session can be opened; selecting a queued agent that has none notifies instead. Typing anything at a non-empty prompt behaves normally — the view only captures arrow keys when the prompt is empty. Inside the conversation overlay, press `Enter` to steer the running agent — type a message and `Enter` to send it (`Esc` or an empty submit returns), and it redirects the agent the same way the `steer_subagent` tool does. `/subagents → Settings → Fleet view` turns navigation off without hiding the tree; use `/subagents → Settings → Widget` (`all`/`background`/`off`) to choose which agents the tree shows.

### Agent mentions

Subagents are addressable. Every agent has a typeable handle — the agent type, lowercased, numbered when instances collide (`explore`, `explore-2`) — and `@handle <message>` at the prompt talks to that agent, whatever state it happens to be in. Type `@` to pick one:

```
❯ @
  @auth-audit     send message · Explore · running · audit the auth flow
  @explore-2      send message · running · find flaky tests
  @code-review    resume · code-review · check the diff
  @plan           start agent · Software architect agent for designing implementation plans.
  index.ts        src/index.ts                        ← pi's own file rows, still there
  index.d.ts      dist/index.d.ts
```

The handle names the **agent**, not one process, so a single syntax covers its whole lifecycle:

| State | `@explore fix the flaky test` does |
|-------|-----------------------------------|
| running or queued | sends the message into its conversation, exactly as `steer_subagent` would |
| finished | **resumes** it in the background from its existing session, continuing where it left off |
| finished long ago, record gone | **reopens** its session from disk and continues there |
| never started | **starts** it — by default, through a clone of this conversation ([below](#starting-a-new-agent)) |

No turn is ever spent in the main conversation, and nothing about the mention enters the chat. The answer comes back as the ordinary background-completion notification, so the main model can relay it.

#### Starting a new agent

Claude Code does not start a mentioned agent itself. `@agent-<type>` becomes an *attachment* appending a `<system-reminder>` to your prompt — "the user has expressed a desire to invoke the agent X; please invoke the agent appropriately, passing in the required context to it" — and the main model makes the tool call. There is no tool forcing and no allowed-tools narrowing: the mention constrains *which* agent, not what it is told. So the model writes the agent's prompt, giving it the conversation context a cold spawn lacks.

The cost is a visible turn — the model's reasoning and its tool block, narrating a decision you already made by typing the handle. This extension keeps the mechanism and moves it off-screen. The conversation is copied into a throwaway in-memory session, that clone takes the turn holding only the `Agent` tool, and what it starts is an ordinary top-level agent:

```
@cyan whats your favorite color        →  (nothing in the chat)
  └─ clone of this conversation, off-screen
       └─ Agent(subagent_type: "cyan", prompt: …)
            ▸ Cyan Agent   favorite color        ← widget, fleet row, handle
```

It is a literal clone — the session's own entries and the same system prompt, not [`inherit_context`](#agent-frontmatter)'s text rendering of them — taken from memory and compaction-aware, so what the copy reads is what the main model is working from. The clone gets one tool and one job; it cannot read, write or run anything, because an invisible turn with the full toolset could do invisible work. The agent it starts is attributed to the *real* session, so its transcript and `rootSessionId` land where they would have anyway, and it carries no `tool-use-id` — the main conversation never issued one.

| Mode | `@plan sketch the migration`, with no Plan agent running |
|------|----------------------------------------------------------|
| `model` (default) | a clone of this conversation takes the turn off-screen and calls `Agent`, so the agent starts with a prompt **written from the conversation**. Nothing reaches the chat but a `Prompting @plan…` toast — the wording marks the wait for that turn, where `direct`'s `Started @plan` means it is already running |
| `direct` | the agent starts here, immediately, with your message verbatim as its prompt. No model call at all, so no latency before it begins |
| `off` | `@` means only "attach a file" again |

Either way the started agent honours its own frontmatter — `model:`, `thinking:`, `max_turns:` all apply, since neither path passes them and the agent's config wins. Mentioning something as the very first thing in a session works: there is simply no history to carry, and the clone still runs on your model and system prompt. If it cannot deliver at all — a model can always answer in prose instead of calling the tool — the agent is started directly with your text and the toast says so, rather than leaving you with nothing running.

`model` is also the only mode that works outside the TUI: `pi -p '@plan the migration'` clones, spawns, and reports through the normal completion path, where a direct start would have detached the agent and printed nothing. Messaging and resuming stay TUI-only for that reason, in both modes.

Two things to weigh against `direct`: the clone re-sends the whole conversation, and the agent does not start until that turn finishes.

**Named agents.** The `Agent` tool takes an optional `name`, so the orchestrator can call one `auth-audit` instead of leaving you to tell `@explore-2` from `@explore-3`. A name is *additive*: the type-derived handle is still assigned, so `@explore` keeps reaching that agent rather than starting a second one beside it. Both names share one namespace — an alias can never shadow a live handle or the reverse — and the popup shows one row per agent, under its alias, with the type moved into the description. `steer_subagent` and `get_subagent_result` accept a handle too, so you and the model address agents the same way.

**Resuming much later.** Because subagent sessions are persisted by default ([`rememberAgents`](#persistent-settings)), a handle keeps working after the agent's in-memory record is evicted: `@explore anything else?` reopens the conversation from disk. Only the *definition* is re-resolved, so a continuation runs under the agent type's current frontmatter, not the one the first run used. If the type has since been deleted or disabled, the resume is refused rather than falling back to another agent — re-enable it and the handle works again. Names from an evicted agent stay reserved, so a later Explore becomes `explore-2` rather than shadowing something you can still reach; the 100 most recent are kept, and all of them are forgotten on `/new` and session switch. A resumed agent takes those names back, so `@explore` keeps meaning the same conversation. An agent whose session was only ever in memory leaves nothing to reopen, and the mention starts a fresh one instead; if the session file has since been deleted, the mention says so and frees the handle rather than silently sending your message to a new agent.

The grammar mirrors Claude Code's, and is deliberately narrow so nothing gets swallowed by accident:

| Input | Goes to |
|-------|---------|
| `@explore fix the flaky test` | the `explore` agent |
| `@agent-explore fix the flaky test` | the same agent — Claude Code's manual spelling, accepted as a synonym |
| `@main @explore is not a mention` | the main model, with `@main ` stripped — the escape hatch |
| `@explore` (no message) | the main model — a bare handle is never a send |
| `hey @explore look at this` | the main model — only a **leading** mention is routed |
| `@src/index.ts summarize this` | the main model, with pi's normal file attachment |
| `@nosuchagent hello` | the main model, verbatim — no agent, no type, no interception |

While an agent is live its handle addresses *it*, so `@explore` never starts a second Explore alongside a running one — use the `Agent` tool for deliberate parallelism. `@<agent-id>` works too. `main` is reserved and can never be an agent's handle (a type slugging to it gets `main-2`); handles are capped at 64 characters. A handle written as typed always wins over the `@agent-` form, so an agent genuinely called `agent-explore` stays reachable. [Nested subagents](#nested-subagents) are not addressable — they are hidden from every top-level surface and only their owner may steer them, so a handle that would name one starts a fresh top-level agent instead of reaching through that boundary. Suggestions list live agents first, then resumable ones, then startable types — and then pi's own file rows, in the same popup: `@` stays the file picker it always was, and the handles are added to it rather than replacing it. Disable the whole thing via `/subagents → Settings → Agent mentions`.

A `direct`-mode start takes the non-tool spawn path shared with the scheduler and cross-extension RPC, so — like those — it writes no `.output` transcript. That is the trade for skipping the model call: a `model`-mode start goes through the real `Agent` tool and keeps everything. Live tool activity and the turn counter are *not* part of that trade — a direct start renders them like any other agent. A mention-*resumed* agent goes through the full resume wiring and keeps both in either mode.

Individual agent results render Claude Code-style in the conversation:

| State | Example |
|-------|---------|
| **Running** | `⠹ ↻3≤30 · 3 tool uses · 12.4k token (8%)` / `⎿ searching, reading 3 files…` |
| **Completed** | `✓ ↻8 · 5 tool uses · 33.8k token (62%) · 12.3s` / `⎿ Done` |
| **Wrapped up** | `✓ ↻50≤50 · 50 tool uses · 89.1k token (84% · ⇊2) · 45.2s` / `⎿ Wrapped up (turn limit)` |
| **Stopped** | `■ ↻3 · 3 tool uses · 12.4k token (8%)` / `⎿ Stopped` |
| **Error** | `✗ ↻3 · 3 tool uses · 12.4k token (8%)` / `⎿ Error: timeout` |
| **Aborted** | `✗ ↻55≤50 · 55 tool uses · 102.3k token (95% · ⇊3)` / `⎿ Aborted (max turns exceeded)` |

Completed results can be expanded (ctrl+o in pi) to show the full agent output inline.

By default, foreground and background agents each stream their full conversation to a per-subagent transcript — a JSON-lines file at `<os-tmpdir>/pi-subagents-<uid>/<cwd>/<session>/tasks/<agent-id>.output` (owner-only `0700`, cleared on reboot). Set `output_transcript: false` on a custom agent to write no transcript path or file for it, or set `outputTranscript: false` in `subagents.json` to make transcripts opt-in for the whole project (frontmatter overrides the project default). This governs **only** the transcript: it is independent of `persist_session` (the pi session on disk), and it does not affect `isolation: worktree` (which commits the agent's work to a git branch) or `memory:` (durable files) — set those accordingly if the goal is to keep a run off disk entirely. Background agent completion notifications render as styled boxes:

```
✓ Find auth files completed
  ↻3 · 3 tool uses · 12.4k token · 4.1s
  ⎿  Found 5 files related to authentication...
  transcript: /tmp/pi-subagents-501/home-user-project/sess-1/tasks/agent-abc123.output
```

Each background agent completion is delivered independently as soon as it finishes; the LLM receives structured `<task-notification>` XML for parsing, while the user sees the themed visual.

## Default Agent Types

| Type | Tools | Model | Prompt Mode | Description |
|------|-------|-------|-------------|-------------|
| `general-purpose` | all 7 | inherit | `append` (parent twin) | Inherits the parent's full system prompt — same rules, CLAUDE.md, project conventions |
| `Explore` | read, bash, grep, find, ls | inherit (set one with `/subagents`) | `replace` (standalone) | Fast codebase exploration (read-only) |
| `Plan` | read, bash, grep, find, ls | inherit | `replace` (standalone) | Software architect for implementation planning (read-only) |

The `general-purpose` agent is a **parent twin** — it receives the parent's entire system prompt plus the tool-guidance bullets, so it follows the same rules the parent does. Explore and Plan use standalone prompts tailored to their read-only roles. No agent is told it is a sub-agent: the task says what to do, and the nesting is pi's business rather than the child's.

Default agents can be **ejected** (`/subagents` → Agent types → select agent → Eject) to export them as `.md` files for customization, **overridden** by creating a `.md` file with the same name (e.g. `.pi/agents/general-purpose.md`), or **disabled** with an `enabled: false` frontmatter line or an `enabled: false` override in `subagents.json` (via Disable in `/subagents` → Agent types, or space on the row in `/subagents` → Per-agent defaults).

## Custom Agents

Define custom agent types by creating `.md` files. The frontmatter `name:` is the `subagent_type` and dispatch identity, falling back to the filename when absent; `display_name` only changes the UI label. Claiming a default agent's name overrides it.

Agents are discovered from three locations (higher priority wins):

| Priority | Location | Scope |
|----------|----------|-------|
| 1 (highest) | `.pi/agents/<name>.md` | Project — pi's config dir; authoritative, and where `/subagents` writes |
| 2 | `.agents/agents/<name>.md` | Project — the shared cross-tool `.agents` workspace (same convention as `.agents/skills/`) |
| 3 | `$PI_CODING_AGENT_DIR/agents/<name>.md` (default `~/.pi/agent/agents/<name>.md`) | Global — available everywhere |

Project-level agents override global ones with the same name, so you can customize a global agent for a specific project. If both project locations define the same name, **`.pi/agents/` wins** — `.pi` stays the project authority; `.agents/agents/` is an additional read location for projects that keep their agent assets in the `.agents` workspace. The global location follows the upstream `PI_CODING_AGENT_DIR` env var — set it to relocate all pi-coding-agent state (agents, skills, settings) to a custom directory. An agent's name is its frontmatter `name:`, falling back to the filename, so two files can now claim the same one — the later load wins, and the warning below names the file that took over.

An unreadable or unparseable agent file is skipped, not fatal — a warning names the file and the error. If it was overriding a same-named agent, a second line names the file that loads instead. Set `strictAgentFiles: true` in `subagents.json` (or `/subagents → Settings → Strict agent files`) to fail startup on a broken file instead; mid-session reloads still only warn.

### Example: `.pi/agents/auditor.md`

```markdown
---
color: red
description: Security Code Reviewer
tools: read, grep, find, bash
model: anthropic/claude-opus-4-6
thinking: high
max_turns: 30
---

You are a security auditor. Review code for vulnerabilities including:
- Injection flaws (SQL, command, XSS)
- Authentication and authorization issues
- Sensitive data exposure
- Insecure configurations

Report findings with file paths, line numbers, severity, and remediation advice.
```

Then spawn it like any built-in type:

```
Agent({ subagent_type: "auditor", prompt: "Review the auth module", description: "Security audit" })
```

### Frontmatter Fields

All fields are optional — sensible defaults for everything.

| Field | Default | Description |
|-------|---------|-------------|
| `description` | filename | Agent description shown in tool listings |
| `name` | filename | **The agent's type** — what `subagent_type` and `@handle` address. Claude Code's rule: the filename doesn't have to match, so `blubb.md` with `name: code-review` dispatches as `code-review`. Omit it and the filename is used. Any value works except one containing `:`, which Claude Code reserves for plugin-scoped identifiers — such a file is skipped with a warning. Two files may declare the same name; the later load wins, as a filename clash always did |
| `display_name` | the type | Label shown in the UI (widget, agent list, badges) — cosmetic only, and independent of `name`. Claude Code has no equivalent; a file that sets only `name` badges as its type, unchanged |
| `color` | — | Background color for the agent name badge in the Agent tool header, widget, FleetView, and conversation viewer. Supports Claude Code's `red`, `blue`, `green`, `yellow`, `purple`, `orange`, `pink`, `cyan` (the values its own default theme uses); quoted six-digit hex such as `"#8B5CF6"`; and Agency Agents aliases (`amber`, `teal`, `indigo`, `gold`, `neon-green`, `neon-cyan`, `metallic-blue`, `violet`, `rose`, `lime`, `gray`/`grey`, `fuchsia`, `slate`, `navy`). Badge text is black or white, whichever clears 4.5:1 against the rendered background — Claude Code uses one inverse color for every badge. Invalid values render no badge and preserve each surface's existing theme foreground |
| `tools` | all 7 | Which tools the agent can call. Built-in names (`read, grep, …`), `*` / `all` (all built-ins), `none`, and `ext:<extension>` / `ext:<extension>/<tool>` selectors for extension tools. See [Tool & extension scoping](#tool--extension-scoping) below |
| `extensions` | `true` | Which extensions to load for the agent. `true` (all defaults), `false` (none), or an explicit list: `[mcp, "/abs/path.ts", "*"]`. See [Tool & extension scoping](#tool--extension-scoping) below |
| `exclude_extensions` | — | Extension denylist applied after `extensions:` — exclude wins. Plain names only (case-insensitive), no paths or `*`. Useful with `extensions: true` to drop one extension (e.g. `pi-notify`) |
| `skills` | `true` | `true` inherits the parent's skills; `false` inherits none. A comma-separated list preloads **only** those skills into the system prompt and does not inherit the rest (see [Skill Preloading](#skill-preloading) for discovery locations) |
| `memory` | — | Persistent agent memory scope: `project`, `local`, or `user`. Auto-detects read-only agents |
| `disallowed_tools` | — | Comma-separated tools to deny even if extensions provide them |
| `isolation` | — | Set to `worktree` to run in an isolated git worktree, or `off` to refuse one even when the caller passes `isolation: "worktree"` (frontmatter is authoritative). `none`, `no`, and `false` are accepted spellings of `off` |
| `model` | inherit parent | Model — `provider/modelId` or fuzzy name (`"haiku"`, `"sonnet"`). Dot/dash and trailing-date spelling variants are tolerated; a provider-qualified pin must resolve to that provider/model or the spawn is refused |
| `thinking` | inherit | off, minimal, low, medium, high, xhigh, max — actual availability depends on your pi version and model; pi clamps unsupported levels down |
| `max_turns` | unlimited | Max agentic turns before graceful shutdown. `0` or omit for unlimited |
| `persist_session` | `subagents.json` `rememberAgents` (default `true`) | Persist this subagent as a normal pi session instead of keeping the session in memory only; overrides the `rememberAgents` project default in both directions. It records its spawning session as parent, so it nests under it in `/resume`. The subagent's `.output` transcript is still written either way unless `output_transcript: false` |
| `output_transcript` | `true` (or `subagents.json` `outputTranscript`) | Write this subagent's `.output` transcript; when set, overrides the `subagents.json` `outputTranscript` default. Set `false` to write no transcript file or path. Governs only the transcript — independent of `persist_session`, `isolation: worktree`, and `memory:` |
| `session_dir` | pi default | Optional session directory when `persist_session: true`; omitted uses pi's normal session location, and relative paths resolve from the agent cwd. A session outside the parent's session directory (this override, or `isolation: worktree`) is listed separately, so it shows as a root instead of nesting |
| `allowed_subagents` | none | Opt in to scoped nested `Agent`, `get_subagent_result`, and `steer_subagent` tools. Omitted / empty / `none` / `false` = no nesting; `all` (or `"*"` / `true`) = any enabled agent; comma-separated list = only those agent types |
| `prompt_mode` | `replace` | `replace`: body is the full system prompt (no AGENTS.md / CLAUDE.md inheritance). `append`: body appended to parent's prompt (agent acts as a "parent twin" — inherits parent's AGENTS.md / CLAUDE.md) |
| `inherit_context` | `false` | Fork parent conversation into agent |
| `run_in_background` | — | Pin this agent to background (`true`) or foreground (`false`). Omit to follow `backgroundByDefault` |
| `isolated` | `false` | Hermetic specialist mode: forces `extensions: false` + `skills: false` + drops `ext:` selectors. Only built-in tools. Distinct from `isolation: worktree` (filesystem) |
| `enabled` | `true` | Set to `false` to disable an agent (useful for hiding a default agent per-project) |

Agent frontmatter and project settings control `max_turns`; the driving agent cannot choose a turn limit in an `Agent` call. For the other configurable fields, frontmatter is authoritative: if an agent file sets `model`, `thinking`, `inherit_context`, `run_in_background`, `isolated`, or `isolation`, those values are locked for that agent, and `Agent` tool parameters only fill fields the agent config leaves unspecified. A `model`/`thinking` written by `/subagents` is a *default*, not a pin — see [Subagent Defaults](#subagent-defaults) for the full precedence.

**Model resolution.** A `model:` pin is matched against pi's registry tolerantly for cosmetic id variations: `.` and `-` are equivalent in version numbers (`claude-haiku-4.5` ≡ `claude-haiku-4-5`), and a trailing `-YYYYMMDD` date stamp is optional (`anthropic/claude-haiku-4-5-20251001` matches an undated registry id and vice-versa). Unqualified aliases such as `"haiku"` remain fuzzy. A provider-qualified `provider/modelId` pin must resolve to that provider and model; if it is unavailable or resolves elsewhere, the spawn is refused rather than silently switching providers or inheriting the parent's model. `/subagents → Agent types` flags an unavailable pin as `(unavailable, spawn refused)`, and a `/subagents` default as `(default)`. (This is distinct from [Model Scope](#model-scope) enforcement, which matches the `enabledModels` allowlist by *exact* entry.)

### Nested subagents

Nested delegation is default-off. Set `allowed_subagents` only on a non-isolated custom agent that owns a real fan-out responsibility:

```yaml
---
tools: read, grep, find
extensions: false
allowed_subagents: support-file-finder, support-callsite-tracer   # or `all`
---
```

**The allowlist is a privilege boundary, not just a routing hint.** A child runs with *its own* `tools:`, `extensions:`, and `isolated:` — the parent's restrictions are not inherited — so delegation grants the parent the union of what the listed agents can do. The read-only agent above can write and run commands through any listed agent that can, and `all` reaches every enabled agent including `general-purpose`. Choose the list as carefully as you would choose `tools:` itself; that is the main reason this is default-off.

`allowed_subagents` is runtime-enforced. A comma-separated list restricts nesting to those types; `all` (or `"*"` / `true`, matching how `extensions:` and `skills:` take booleans) allows any enabled agent; omitted, empty, `none`, or `false` means no nested tools are injected at all. Unknown, disabled, and out-of-list types are rejected rather than falling back — regardless of the project's [fallback agent](#persistent-settings) setting, so a configured fallback can never hand a nested caller an agent outside its allowlist — and a nested `model:` is validated against [Model Scope](#model-scope) exactly like a top-level spawn. A nested call may omit `subagent_type` only when the allowlist names exactly one agent, which is then used; anything wider is refused with the filtered list, since there is no project-level fallback to consult here. Result, resume, and steering operations are ownership-scoped, so a parent can control only its own children. Nested records remain internal to that parent and do not appear in top-level tools, lifecycle events, or agent UI — so when a parent finishes, is stopped, or ends a resumed turn, its nested children are stopped with it. They do write their own `.output` transcript (subject to the same `output_transcript` gate), filed under the root session's directory alongside their ancestors', so a nested run can still be inspected after the fact. Their token usage is folded into every ancestor's totals up to the top-level agent (lifecycle events, completion notifications, `/subagents`), so nested spend stays attributable at any depth even though the children themselves stay hidden. A nested result that ends `stopped`, `aborted`, or `steered` is labelled as partial, the same guarantee top-level results carry.

The hard cap is depth 2 by default: main session (0) → subagent (1) → nested child (2). Change it project-wide with `maxSubagentDepth` in `subagents.json` (or `/subagents → Settings → Nested depth`); `0` or `1` turns nesting off everywhere. An agent already at the cap gets no nested tools at all — not even `get_subagent_result`, since it can never own a child. A child must independently set `allowed_subagents` to delegate again; isolated agents never receive nested tools.

Nested children occupy no concurrency slot, in either pool — their parent already holds one, and queueing them behind it would deadlock a parent waiting on its own child. The depth cap bounds how *deep* nesting goes, not how *wide*: a parent's only limit on concurrent children is that each spawn costs it a turn. Pair `allowed_subagents` with a `max_turns` value in that agent's frontmatter if you want a hard ceiling on its fan-out; the parent cannot set the limit in a nested `Agent` call.

Because a subagent session never activates this extension (that is what keeps a child from building a second agent manager, and it is why nested tools are injected directly instead), a subagent also gets none of the extension's other surfaces: no `/subagents` command, no cross-extension RPC handlers, no `subagents:ready` event.

### Tool & extension scoping

`extensions:` decides **which extensions load**, `tools:` decides **which tools surface to the LLM**. They compose:

```yaml
# Default (both omitted): all extensions load, all 7 built-ins surface

tools: read, grep, find           # narrow to listed built-ins; extensions still load
tools: "*"                        # all 7 built-ins (alias: `all`)
tools: none                       # zero built-ins (alias: `""`)
tools: "*, ext:mcp/search"        # built-ins plus one extension tool

extensions: false                 # no extensions load
extensions: [mcp]                 # only mcp loads
extensions: ["*", "/abs/foo.ts"]  # all defaults plus one path-loaded extension

exclude_extensions: pi-notify     # everything except pi-notify (with extensions: true)

# Specialist: load one extension, expose only one of its tools, keep built-ins
extensions: [mcp]
tools: "*, ext:mcp/search"

isolated: true                    # hermetic: built-ins only, no extensions/skills/context
```

A few rules the examples don't make obvious:

- `extensions:` is the sole loading authority. `ext:foo` in `tools:` narrows what surfaces; it can't load `foo` on its own. Mismatches fire `extension-error:…` warnings.
- Any `ext:` entry flips extension tools to an explicit allowlist — unnamed extensions still load (handlers fire) but expose no tools. So `tools: "*, ext:mcp/search"` exposes only `search` from `mcp`, nothing from any other extension.
- Extension names match case-insensitively (`[Mcp]` = `[mcp]`); tool names in `ext:foo/bar` stay case-sensitive.
- Extensions that register tools **lazily** work too. MCP-backed extensions typically can't enumerate their tools until their servers connect, so they register from `session_start` or `before_agent_start` rather than at load. Subagent scoping is re-derived as tools appear, so these surface normally — including under `ext:` selectors, which keep narrowing correctly no matter when a tool shows up.
- Extensions bound into a subagent see **both ends** of that session's lifecycle: `session_start` when the agent starts, `session_shutdown` (reason `quit`) when its session is disposed — on quit, and when its record is evicted ~10 minutes after it finishes. Release per-session resources there; anything left armed outlives the session it belongs to. Handlers are given three seconds on quit, after which teardown proceeds regardless.
- An installed **package** extension matches by its package short name (`@scope/pi-subagents` → `[pi-subagents]`), in addition to its path-derived name (a package whose entry is `src/index.ts` also answers to `[src]`). Prefer the package name — the path-derived one is incidental.
- Plain `tools:` typos fail loudly: `tools: reed, grep` fires `tools-error:…` instead of silently producing an under-tooled agent.
- `exclude_extensions:` wins over `extensions:` and over `ext:` selectors — an excluded extension never loads and a `tools: ext:` entry can't pull it back. Plain names only (no paths, no `*`); a name matching nothing fires an `extension-error:…` warning.
- `exclude_extensions:` is **not a sandbox**: excluded extensions' factory code still executes once during loading. Exclusion suppresses their tools and their bound lifecycle hooks (`pi.on` handlers like `session_start` only fire for extensions bound to the session), but not other load-time side effects — a factory that subscribes directly to the shared `pi.events` bus stays live. Don't rely on it to contain an untrusted extension.
- Array and string forms are equivalent: `[a, b]` == `"a, b"`.

**How an agent's scope is advertised.** The Agent tool description lists every available agent with a `(Tools: …)` suffix, and that suffix is what the orchestrator reads when deciding where to route work. It describes **built-in scope only** — extension tools are resolved when the agent runs (extensions may register lazily, see above), so they can't be enumerated when the description is built:

| `tools:` | suffix |
|---|---|
| omitted, `*`, or `all` | `*` |
| a list of built-ins | that list, e.g. `read, grep` |
| `none` with `isolated: true` or `extensions: false` | `none` |
| `none`, or only `ext:` entries, with extensions loading | `no built-ins, extension tools only` |

The last two rows are separate because zero built-ins is not zero tools: `tools: none` alongside `extensions:` still surfaces every extension tool, so calling it `none` would understate what the agent can do. Note `*` doesn't enumerate extension tools either — an agent with `tools: "*, ext:mcp/search"` advertises `*`.

## Tools

### `Agent`

Launch a sub-agent.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `prompt` | string | yes | The task for the agent |
| `description` | string | yes | Short 3-5 word summary (shown in UI) |
| `name` | string | no | Memorable name for this agent (`auth-audit`), addressable as `@name` and accepted by `steer_subagent`/`get_subagent_result`. Additive — the type-derived handle is still assigned |
| `subagent_type` | string | no | Agent type (built-in or custom). Omit it — or pass an unknown name — and `fallbackSubagent` decides, `general-purpose` by default |
| `model` | string | no | Model — `provider/modelId` or fuzzy name (`"haiku"`, `"sonnet"`). Dot/dash and trailing-date spelling variants are tolerated; a provider-qualified pin must resolve to that provider/model or the call is refused |
| `thinking` | string | no | Thinking level: off, minimal, low, medium, high, xhigh, max (availability depends on pi version and model) |
| `run_in_background` | boolean | no | Defaults to `true`; `false` blocks and returns the result inline |
| `resume` | string | no | Agent ID to resume a previous session |
| `isolated` | boolean | no | No extension/MCP tools |
| `isolation` | `"off"` \| `"worktree"` | no | `worktree` runs in an isolated git worktree; `off` (the default) does not. Absent from the schema entirely when `worktreeIsolation: false` |
| `inherit_context` | boolean | no | Fork parent conversation into agent |

### `SubagentWorkflow`

Run a deterministic script that orchestrates many subagents. Returns a task id immediately; the run continues in the background and notifies on completion.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `script` | string | no | The workflow source. Must begin with `export const meta = { name, description }` |
| `scriptPath` | string | no | Path to a script file. Takes precedence over `script` and `name` |
| `name` | string | no | A saved workflow — `<name>.js` in `.pi/workflows/`, `.agents/workflows/` or `<agent dir>/workflows/`, carrying an `export const meta` declaration |
| `args` | any | no | Passed through to the script as the `args` global, verbatim |
| `resumeFromRunId` | string | no | Replay an earlier run in this session — its unchanged leading `agent()` calls return their recorded results instead of spawning |
| `title` / `description` | string | no | Accepted and ignored, as in Claude Code — a workflow is named by its `meta` block |

At least one of `script` / `scriptPath` / `name` is required; `scriptPath` wins over `script`, which wins over `name`. Each invocation's script is persisted to the session directory and its path returned, so iterating means editing that file and re-running rather than resending the source. A saved workflow reports its own file instead, so the same loop works on it — project `.pi/workflows/` shadows a same-named global one. Those directories are ordinary folders that may hold other scripts, so only files carrying the `export const meta = { name, description }` declaration are listed or resolved; naming anything else reports that it is not a workflow rather than running it. The check is a regex over the source — nothing in the file is executed to make it, and even a real parse evaluates only the `meta` object literal, in an empty `node:vm` context with a 100ms bound.

```js
export const meta = {
  name: 'auth-audit',
  description: 'Find routes missing auth checks, then verify each finding',
  phases: [{ title: 'Scan' }, { title: 'Audit' }],
}

phase('Scan')
const listing = await agent('List every route file under src/routes/. One path per line.')
const files = listing.split('\n').map(s => s.trim()).filter(Boolean)
log('auditing ' + files.length + ' files')

phase('Audit')
return await pipeline(
  files,
  file => agent(`Audit ${file} for missing auth checks.`, { label: `audit:${file}` }),
  (found, file) => agent(`Try to REFUTE this finding about ${file}: ${found}`, { label: `verify:${file}` }),
)
```

Concurrency is capped at `max(1, min(16, cpus - 2))` — the run's own limit, independent of the session's `maxConcurrent` pool, which its agents do not enter — and 4096 items per `parallel`/`pipeline` call. The total number of agents a run may schedule is uncapped: a loop meant to run for days passes any fixed ceiling.

**Full guide:** [`docs/workflows.md`](https://github.com/tintinweb/pi-subagents/blob/master/docs/workflows.md) — how the model writes the script for you, how to edit and re-run it, how to save one as a reusable named workflow, plus the complete `agent()` option reference, recipes and troubleshooting.

### `get_subagent_result`

Check status and retrieve results from a background agent.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `agent_id` | string | yes | Agent ID to check |
| `wait` | boolean | no | Wait for completion |
| `verbose` | boolean | no | Include full conversation log |

Cancelling a `wait: true` call (for example, with `Esc`) stops only the wait. The background agent keeps running, and its completion notification still arrives normally.

### `steer_subagent`

Send a steering message to a running agent. The message interrupts after the current tool execution.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `agent_id` | string | yes | Agent ID to steer |
| `message` | string | yes | Message to inject into agent conversation |

### `manage_schedules`

The model's only door to scheduled work: create, list, get, update, run, pause, resume, cancel, and the
bulk `pause_all` / `cancel_all`. See [Scheduling](#scheduling) for the verbs and the two execution
homes.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `action` | string | yes | `create`, `preview`, `list`, `get`, `update`, `run`, `pause`, `resume`, `cancel`, `pause_all` or `cancel_all` |
| `id` | string | for every single-job verb | The id `create` or `list` returned |
| `schedule` | string | to create, preview | Interval (`25m`) in both homes; a one-shot (`+10m` / ISO) in both; 6-field cron cold only |
| `prompt` | string | to create | What each fire is asked to do |
| `backend` | string | no | `cold` (default) or `live` (a loop that re-enters this conversation); on the bulk verbs it narrows to one home |
| `maxRuns` | number | no | Stop after this many fires. `0` clears an existing bound |
| `until` | string | no | ISO instant after which it must not fire. `""` clears an existing stop time |
| `timezone` | string | no | IANA zone a cron expression is read in, e.g. `America/Los_Angeles`. Defaults to this machine's zone, recorded on the job |
| `pauseAfterFailures` | number | no | Pause after this many failed fires in a row. Default `3`; `0` never pauses |
| `name`, `subagent_type`, `model`, `thinking`, `max_turns` | — | no | Cold jobs only: what each fire runs as |

## Commands

| Command | Description |
|---------|-------------|
| `/subagents` | The agent hub — agent types, running agents, per-agent defaults, scheduled jobs, workflow runs, create new agent, settings |
| `/subagents → Per-agent defaults` | Configure per-agent defaults — enable/disable, default model, default thinking level |

`/subagents → Workflows` (shown only when [workflows](#persistent-settings) are on) opens a framed inspector over a run: one column of phases in the order their work began, with the phase you are looking at expanded in place.

```
 ps-drive-loop
 One QE self-improvement round: E2E, run a batch, triage, consolidate, fix …   27/40 agents

 ╭ Triage · 16 agents ────────────────────────────────────────────────────────────╮
 │ ❯ ✔ E2E                                                              1/1 · 41s │
 │   ⠋ Run ▸ ps-drive-tc                26/32 · ✘ 1 failed · 6 running · 1m50s │
 │       ✔ Run                                                   16/16 · 1m30s │
 │       ⠋ Triage                   10/16 · ✘ 1 failed · 6 running · 20s │
 │         ✔ triage:ps-6110 · 9.0k tok                                    20s │
 │         ✔ triage:ps-6147 · 9.0k tok                                    20s │
 │   ◌ Consolidate                                             0/1 · 1 queued │
 ╰────────────────────────────────────────────────────────────────────────────────╯
 ↑↓ select · ⏎ agents · f filter · x stop · esc close
```

Rows are ordered by when their work started, not by how the script declared them — a `pipeline()` starts stage 2 for one item while another is still in stage 1, and the list follows what actually happened. A nested `workflow()` hangs under the phase that awaited it: the phase reads `Run ▸ ps-drive-tc` and the child run's own phases sit indented beneath it, rather than arriving as siblings whose titles carry a `▸ name › ` prefix. `⏎` on a phase expands its agents in place (`⏎` again, or `←`, collapses it); `⏎` on an agent opens its **Prompt**, **Activity** and **Outcome**, where `⏎` reaches the conversation and `e` expands the prompt. `↑↓` (or `j`/`k`) move and `f` cycles the state filter, naming it in the frame's title.

Two things the counts say that they used to hide. A phase shows **settled over total** — a failed agent ran, it just ran badly, so `2/2 · ✘ 1 failed` rather than `1/2` beside a `✘`, which read as an agent that never got a turn. And a declared phase that has not started gets **no row at all**: it is counted in the header instead (`4 phases to go`), because an empty row looks like work that stalled rather than work that has not begun.

The dialog opens as a centered overlay, like the conversation viewer an agent row opens, and sizes itself to what it holds, between six rows and twenty-two, so a three-agent run is not twenty rows of nothing and a two-hundred-agent one scrolls inside the pane. It opens on the row that is running — or, for a settled run, on whatever ran last. Long titles truncate with `…` rather than tearing the frame. With more than one workflow in the session it asks which, newest first.
The run itself takes five keys, and the footer offers each only while it can actually do something:

| Key | What it does |
|-----|--------------|
| `x` | Stop the run. Live runs only — a settled one has nothing left to stop |
| `p` | Pause / resume. Pausing stops *starting* agents; ones already running are left to finish, because killing model work mid-turn throws away everything it has spent. Held time is subtracted from the run's elapsed clock |
| `s` | Skip the selected agent: its `agent()` call returns `null`, exactly as a terminal failure does, and the row renders skipped. Offered while the agent is queued or running |
| `r` | Retry the selected agent: the child is stopped and the same call runs again, so the script's `agent()` promise is still the one waiting and gets the new answer. Running agents only — once a call has settled its value is already the script's, and a re-run would have nowhere to put one. The row then reads `attempt 2 · user retry` |
| `⏎` (agent detail), `c` (either level) | Open the selected agent's **conversation** — the same live, scrolling viewer a fleet-list row opens, over the dialog, which hides itself underneath and comes back when you close it. Works on an agent that has already finished. Offered once the child has a record to open, which excludes a queued agent and one replayed from the resume journal. Records are swept ten minutes after they finish, and the key says so rather than opening an empty viewer |

Skipping is immediate for a running agent and for one held at a pause; an agent parked behind the concurrency limit takes its skip when it reaches the front of the queue.

### CLI flags

| Flag | Description |
|------|-------------|
| `--subagents-workflow-file=<path>` | Run a workflow script at session start |

Use the `=` form. The bare `--flag value` spelling consumes the next argument, so `pi --subagents-workflow-file review.js "do the thing"` would take the prompt as the flag's value. Composes with headless mode: `pi -p --subagents-workflow-file=review.js`. With no tool call to attach to, the run renders as a session entry and its result is handed to the model as context for its next turn.

The `/subagents` command opens a hub, and every screen in it comes back here when closed:

```
Running agents (2) — 1 running, 1 done     ← only shown when agents exist
Agent types (6)                             ← unified list: defaults + custom
Per-agent defaults (6) — model, thinking, enabled
Scheduled jobs (0)                          ← only shown when the scheduler is on
Workflows (0)                               ← only shown when workflows are on
Create new agent                            ← manual wizard or AI-generated
Settings                                    ← max concurrency (background + foreground), max turns, grace turns, join mode
```

- **Running agents** — select one to open its live conversation viewer. It opens with pi's editor at the bottom, focused, so steering is just typing a message and pressing `Enter` — the message redirects the agent (same mechanism as the `steer_subagent` tool). Press `Ctrl+X` (then `Ctrl+X` again to confirm) to stop/abort it — including **background** agents, which a global Esc can't unambiguously target (Esc still stops a blocking foreground `Agent` call). A stopped agent reports its partial output flagged as incomplete, not as a completion. Tool output renders collapsed to a one-line summary; `Ctrl+T` expands or collapses all of it, and clicking a block expands that one. The footer shows the agent's model, cost and context usage.
- **Agent types** — unified list with source indicators: `•` (project), `◦` (global), `✕` (disabled). Each row shows the agent's model, and the highlighted agent's full description appears below the list. The model column flags `(unavailable, spawn refused)` when a configured pin can't be resolved as requested, and shows `(→ provider/id)` when a fuzzy, unqualified alias resolves to a different model. Select an agent to manage it:
  - **Default agents** (no override): Eject (export as `.md`), Disable
  - **Default agents** (ejected/overridden): Edit, Disable, Reset to default, Delete
  - **Custom agents**: Edit, Disable, Delete
  - **Disabled agents**: Enable, Edit, Delete
- **Eject** — writes the embedded default config as a `.md` file to project or personal location, so you can customize it
- **Disable/Enable** — toggle agent availability. Stored as an `enabled` override in `~/.pi/agent/subagents.json`, so no agent file is edited (plugin-provided agents are often symlinks into another repo); a hand-authored `enabled: false` frontmatter is still honoured, and Enable removes it. Disabled agents stay visible in the list (marked `✕`) and can be re-enabled. `/subagents` → Per-agent defaults exposes the same toggle with a choice of scope.
- **Per-agent defaults** — what each agent *runs as* rather than what its file says: default model, default thinking level, enabled. A separate screen from Agent types on purpose — it never edits an agent `.md`, so plugin-provided agents are covered too. See [Subagent Defaults](#subagent-defaults).
- **Create new agent** — choose project/personal location, then manual wizard (step-by-step prompts for name, tools, model, thinking, system prompt) or AI-generated (describe what the agent should do and a sub-agent writes the `.md` file). Any name is allowed, including default agent names (overrides them)
- **Settings** — configure max concurrency (background and foreground), default max turns, grace turns, and join mode at runtime

## Subagent Defaults

`/subagents` → Per-agent defaults configures what each agent *runs as*, without touching its `.md` file. The list is a fixed-height, scrolling window (ten rows at a time) with the highlighted agent's description on a single line below it — the same shape as pi's own `/model` picker, so it never grows or jumps as you move:

```
Subagent defaults  scope: global | project
↑↓ select · ⏎ configure · space toggle · tab scope · esc close

→ ✕◦ Designer        inherit · inherit
    • Explore         gpt-6-luna* · medium*
      general-purpose  inherit · inherit
    (3/12)

Read-only design specialist for turning an explicit design request into an architecture…
```

Keys: `↑↓` move (with `(n/total)` once the list scrolls), `⏎` opens the agent's menu, `space` toggles it enabled/disabled, `tab` switches the storage scope, `esc` closes. The agent's menu:

- **Set default model…** — a scrolling registry picker, a custom `provider/modelId`, or `inherit` to clear it
- **Set default thinking…** — `inherit` or any pi thinking level
- **Clear \<scope\> defaults** — remove this agent's configured overrides
- **Enable / Disable** — toggle availability, stored in settings rather than the agent file
- **Clear model pin / thinking pin in file** — shown only when the `.md` carries an authoritative `model:` / `thinking:`; removes that line so the default can take over

A `*` marks a value that came from a configured default; source indicators match the agent-types list (`•` project, `◦` global, `✕` disabled). **Scope** (toggled with `tab`) decides where edits are saved: `global` (`~/.pi/agent/subagents.json`, applies everywhere) or `project` (`<cwd>/.pi/subagents.json`, overrides global per agent and per field). Changes apply to the next spawn — no restart.

**Precedence.** A default is not a pin. For both `model` and `thinking`:

1. `model:` / `thinking:` in the agent's `.md` — authoritative, refuses to be overridden
2. the caller's `Agent({ model })` (or an RPC caller's option)
3. the `/subagents` default (in `subagents.json` → `agentOverrides`)
4. the shipped default of a built-in agent — a model pinned in code rather than in a file (no built-in agent pins one today, so the model comes from slot 3 or 5)
5. inherit the parent session's model / thinking level

So the driving model can always override a configured default, while an authored file pin still cannot be overridden — clear it from `/subagents` if you want a default to take effect. Plugin-provided agents (an agent `.md` shipped by a package) appear in the same list; their files are never edited by a Disable or a default change.

## Graceful Max Turns

Instead of hard-aborting at the turn limit, agents get a graceful shutdown:

1. At `max_turns` — steering message: *"Wrap up immediately — provide your final answer now."*
2. Up to 5 grace turns to finish cleanly
3. Hard abort only after the grace period

| Status | Meaning | Icon |
|--------|---------|------|
| `completed` | Finished naturally | `✓` green |
| `steered` | Hit limit, wrapped up in time | `✓` yellow |
| `aborted` | Grace period exceeded | `✗` red |
| `stopped` | User-initiated abort | `■` dim |

## Concurrency

There are two independent pools.

**Background** (`maxConcurrent`, default 10). Excess agents are automatically queued and start as running agents complete. The fleet view shows queued agents as a collapsed count. Since agents run in the background by default, nearly every spawn takes a slot; the limit was raised from 4 so that ordinary parallel fan-outs don't queue.

**Foreground** (`maxConcurrentForeground`, default `0` = unlimited). Off by default, so nothing changes unless you set it. pi dispatches a message's tool calls through `Promise.all`, so several `Agent` calls with `run_in_background: false` in one message have always started at once — this bounds that. Useful mainly with local models, where parallel agents thrash the prompt cache ([#253](https://github.com/tintinweb/pi-subagents/issues/253)). A queued foreground agent appears in `/subagents → Running agents` as `queued` and can be stopped there; its `Agent` call says so while it waits and then returns its result normally.

The two are deliberately **not** one limit. A foreground agent blocks the parent anyway — the parent could have done that work itself without paying a slot — so charging it to the background pool would let a saturated pool starve the main session.

The foreground pool does not cover `resume`: a foreground resume reopens an existing session and never reaches the spawn path, so several blocking resumes in one message can still run at once. A *background* resume does take a background slot and queues behind them like any other background agent.

Nested children and a [workflow](#subagentworkflow)'s agents are outside the pool entirely. A nested child would deadlock behind a parent waiting on it; a workflow already bounds its own fan-out at `max(1, min(16, cpus - 2))`, and counting its agents twice would let one run fill the session's pool and starve everything else.

## Join Strategies

All background agents now notify the main agent individually as soon as each one finishes. The previous grouped delivery and its 30-second/15-second waiting periods have been removed. The `defaultJoinMode` setting (`smart`, `async`, or `group`) remains accepted and visible under `/subagents` → Settings → Join mode for compatibility, but no longer changes notification delivery.

## Model Scope

**Opt-in:** off by default. Enable via `/subagents → Settings → Scope models`.

When on, each subagent spawn's effective model is validated against pi's own `enabledModels` list (configured via pi's `/scoped-models` UI). pi-subagents reads that list; it doesn't manage it. Both of pi's settings files are honored: global `~/.pi/agent/settings.json` and project-local `<cwd>/.pi/settings.json`. **Project overrides global** — mirrors pi's `SettingsManager` deep-merge, so a tighter per-project scope (hand-edited into the project settings) is respected.

**Out-of-scope handling depends on source:**

| Model source | Out-of-scope behavior |
|---|---|
| Caller-supplied via `Agent({ model: "..." })` | Hard error returned to the orchestrator, listing allowed models |
| Caller-supplied via cross-extension RPC (`subagents:rpc:spawn`, e.g. pi-tasks `TaskExecute`) | Hard error returned to the calling extension, listing allowed models |
| Pinned in agent frontmatter | Warning toast + the pinned model runs (frontmatter is authoritative) |
| Parent-inherited (neither set) | Warning toast + parent's model runs |

**Design:** `scopeModels` is a guardrail against the orchestrator picking unexpected models at runtime, not a hard policy against user-level config. The "frontmatter is authoritative" guarantee from v0.5.1 still holds for `model:` — caller params can't override frontmatter, and frontmatter pins run even when out of scope (with a visible warning).

**Nested spawns** ([nested subagents](#nested-subagents)) apply the same table against the parent's config root. The hard-error case is identical; the warning cases proceed silently, since a subagent session has no UI to toast to.

**Pattern format:** only exact `provider/modelId` entries are honored (e.g. `anthropic/claude-haiku-4-5-20251001`). Glob patterns (`*sonnet*`), bare model IDs, and `:thinking` suffixes — which pi itself supports — are silently dropped here. pi's `/scoped-models` picker writes exact entries, so the limitation is invisible if you configure scope through the UI. Hand-edited globs produce an empty allowed set (scope check becomes a no-op).

**External backends** (`claude/*`, `agy/*`) cannot appear in that list in any form `resolveEnabledModels` understands, because they name a CLI rather than a model pi serves. They are gated differently: when scope is on, an exact entry (`claude/sonnet`, `agy/neon`) or the backend wildcard (`claude/*`, `agy/*`) in `enabledModels` is how you opt that backend in. Without one, a caller-supplied `claude/*` or `agy/*` model is refused like any other out-of-scope model — which matters, because the CLI such a spawn starts runs with permissions bypassed and the model may have been chosen by the LLM.

**No-op safety:** if `enabledModels` is missing or empty in pi's settings, scope check skips entirely — no false positives, no spurious errors.

## Claude Code backend

A subagent whose model starts with `claude/` is executed by the **Claude Code CLI** (`claude -p`) instead of a pi session:

```yaml
---
name: reviewer
description: Reviews a diff in depth
model: claude/sonnet      # anything after "claude/" is passed to `claude --model`
thinking: high            # → `--effort high`
---
```

Or per call: `Agent({ subagent_type: "general-purpose", model: "claude/opus", ... })`.

Backend selection rides on the model string, not a new frontmatter key — so every spawn path works unchanged: the `Agent` tool, nested delegation, workflow `agent()`, the scheduler, and cross-extension RPC. Which model wins is decided exactly as for any other model (frontmatter pin > caller param > `/subagents` default > shipped default > inherit), so an agent with no `model:` still inherits the parent and runs on pi.

**What's identical.** Only the backend changes. The widget, conversation viewer, `.output` transcript, token/cost accounting, `steer_subagent`, stop/abort, `resume`, structured output (`agent({ schema })`), worktree isolation, compaction reporting, nested delegation and `max_turns` all behave the same, because the CLI's `stream-json` output is translated into the same pi messages and the same runner callbacks the pi path produces.

| pi concept | Claude Code flag |
|---|---|
| `model: claude/opus` | `--model opus` (alias or full id) |
| `thinking: high` | `--effort high` (`minimal` folds to `low`; omitted when unset) |
| `prompt_mode: replace` (default) | `--system-prompt` |
| `prompt_mode: append` | `--append-system-prompt` |
| `agent({ schema })` | `--json-schema` |
| `tools:` / `disallowed_tools:` | `--tools` / `--disallowedTools` |
| `max_turns` | enforced client-side (Claude Code 2.1 has no turn flag), soft-limit steer then hard abort |
| `persist_session` | a sidecar recording the Claude Code session id; `--no-session-persistence` when off |
| `isolation: worktree` | the child runs with `cwd` in the worktree copy |

**Permissions.** Runs use `--dangerously-skip-permissions`. In `-p` mode there is no human to answer a permission prompt, so the alternative is not "safer", it is "the agent stalls" — and this matches how a pi subagent already runs. Because permissions are bypassed wholesale, `tools:` is what actually keeps a restricted agent restricted here: it is translated to `--tools` (`Explore`'s `read, bash, grep, find, ls` becomes `Read,Bash,Grep,Glob,LS,Task`), and `disallowed_tools:` to `--disallowedTools`. Names are mapped from pi's vocabulary, an already-Claude Code name (`WebFetch`, `Glob`, `TodoWrite`, …) passes through, and an entry with no equivalent still warns, as on the pi path. (`Task` rides along with any non-empty allowlist because pi gates further delegation by `max_subagent_depth`, not by `tools:`; `tools: none` really does mean no tools.) A declaration that names *every* pi built-in is treated as unrestricted rather than as an allowlist — that is what an omitted `tools:` parses to, and narrowing it would strip Claude Code's own tools from an agent that never asked to be narrowed. The policy is re-sent on a resume, since both flags are per-invocation.

`--tools` selects from Claude Code's **built-in** set, so it cannot restrict tools contributed by MCP servers; `tools:` is a built-in-tool allowlist, not a capability sandbox.

**Tool rendering.** Claude Code's tool calls are mapped to their pi equivalents before they become messages (`Read`→`read`, `Edit`→`edit`, `Glob`→`find`, `Bash`→`bash`, …), so tool rows render through pi's own components and a Claude Code subagent looks like any other. Arguments are rebuilt into pi's shapes rather than renamed blindly: `file_path`→`path`, `old_string`/`new_string`→`edits: [{ oldText, newText }]`, and Claude Code's millisecond `Bash` timeout is converted to pi's seconds. Tools with no pi counterpart (`TodoWrite`, `WebFetch`, `Task`, …) keep their own name and render as generic cards.

**Nested subagents.** Claude Code's own `Task`-tool subagents are forwarded (`--forward-subagent-text`) and appear as indented, gutter-marked rows rather than being credited to the parent.

**Resume** continues the conversation by Claude Code's own session id, so the CLI keeps the real context (including anything it compacted). It requires the original run to have been persisted — a run started with `persist_session: false` reports that plainly instead of relaying the CLI's error.

**Model scope.** `claude/*` cannot resolve through `enabledModels` — that list holds `provider/modelId` pairs pi can reach — so the allowlist gates the backend differently: when [`scopeModels`](#model-scope) is on, a `claude/…` entry in the same list is how you opt the backend in (`"claude/sonnet"` for one model, `"claude/*"` for all of them). Without one, a caller-supplied `claude/*` model is refused like any other out-of-scope model. Scope enforcement off means no gate, exactly as for every other model.

**Cost** is whatever the CLI reports (`total_cost_usd`, list-price equivalent — $0 for a run the CLI doesn't price, which the UI shows as "no cost reported"). **Context-window percentage is not shown** for these runs: Claude Code reports tokens but no context utilisation, and inventing one from a guessed window would put a confident wrong number on screen.

**Requirements.** `claude` on `PATH` and authenticated (Claude Code 2.1+; `claude setup-token` for a long-lived token). Override the binary with `PI_SUBAGENTS_CLAUDE_BIN`.

**Code Mode.** Claude Code's experimental Code Mode gives the CLI a single `REPL` tool that runs JavaScript making the other calls in one step — its answer to pi's `codemode`, and the only way a `claude/*` agent gets batching at all. Export `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` before starting pi. A `-p` run honours that variable from exactly one place — the `env` block of `--settings`, not the process environment and not `~/.claude/settings.json` (the CLI says as much when it only finds it in the environment) — so this backend re-sends it as a `--settings` payload, and for a restricted agent adds `REPL` to its `--tools` allowlist, because a restricted list that omits it makes the CLI start without Code Mode entirely. It also needs Claude Code 2.1.323+, an Opus/Sonnet/Haiku 5.5+ or Fable 5.2 model, and an account inside Anthropic's rollout; until all three hold it stays inert and the run uses the ordinary tools. A conversation started in Code Mode can only be resumed with it still on, so leave the variable exported for the life of the session.

### Turning the backend off

On a machine that cannot run the CLI — no `claude` binary, or a policy that forbids it — the same Claude models are usually still reachable through a provider pi serves (Copilot, Anthropic, Bedrock). Switch the backend off there and it stops being offered *and* stops being accepted:

```json
// ~/.pi/agent/subagents.json — this machine (a project's .pi/subagents.json overrides it)
{ "claudeCode": false }
```

Or toggle `/subagents` → Settings → Claude Code, which rewrites that key in whichever file already sets it (the global one when neither does) — it never copies the key into a project file, because a machine-scoped switch pinned per project would shadow the global value, and a committed project file would carry it to other machines. Any other settings change leaves the key alone rather than erasing it. Applied live: both the resolution path and the runner read the switch, so a hand-edited file or the menu takes effect on the next spawn. With the backend off:

- `/subagents` no longer lists the `claude/*` rows, so there is nothing to pick by accident.
- Every remaining `claude/*` spec is **refused by name**, wherever it comes from — an agent file's `model:` pin, a `/subagents` default, `Agent({ model: "claude/opus" })`, an already-resolved model object arriving over the extension RPC bridge, a resumed Claude Code conversation, a workflow `agent()` model, or a scheduled job. The message names this switch and the way out.
- It does **not** fall through to the registry. Skipping the spec would let `claude/sonnet` fuzzy-match whatever else answers to "sonnet" and run a model from a provider you never named; refusing is the only answer that cannot silently switch providers.

A registry that defines a real provider called `claude` is untouched: that is an ordinary pi provider, not this backend, and `claude/opus` keeps resolving through it.

The setting is also re-read from disk on every resolution rather than captured once at start-up, so a hand edit takes effect without a restart.

**Testing.** `PI_SUBAGENTS_CLAUDE_LIVE=1 npx vitest run src/claude-code/claude-code.live.test.ts` exercises the real CLI; the default run uses a fake binary and needs no auth.

## Antigravity backend

A subagent whose model starts with `agy/` is executed by the **Antigravity CLI** (`agy`, Google's `agy` binary) instead of a pi session:

```yaml
---
name: reviewer
description: Reviews a diff in depth
model: agy/hydrogen      # one of neon, carbon, hydrogen, opus, sonnet — or any `agy models` id
thinking: high           # → `--effort high`
---
```

Or per call: `Agent({ subagent_type: "general-purpose", model: "agy/neon", ... })`. Backend selection rides on the model string exactly as `claude/*` does, so every spawn path works unchanged — the `Agent` tool, nested delegation, workflow `agent()`, the scheduler, cross-extension RPC and `/subagents` defaults — and an agent with no `model:` still inherits the parent and runs on pi.

| Spec | `agy --model` | Effort rungs |
|---|---|---|
| `agy/neon` | `gemini-4-neon` | low, medium, high, xhigh |
| `agy/carbon` | `gemini-4-carbon` | low, medium, high |
| `agy/hydrogen` | `gemini-4-hydrogen` | low, medium, high, xhigh |
| `agy/opus` | `claude-opus-5-5` | low, medium, high |
| `agy/sonnet` | `claude-sonnet-5-5` | low, medium, high |

The aliases are a convenience list, not a registry: the CLI resolves the id, so any `agy models` id also works (`agy/gemini-4-argon-medium`), and `custom…` in `/subagents` accepts one. Argon is deliberately not an alias — the five above are what this backend offers — but a full id reaches it.

| pi concept | Antigravity mechanism |
|---|---|
| `model: agy/neon` | `--model gemini-4-neon` |
| `thinking: high` | `--effort high`; `minimal` folds to `low`, `max` to `xhigh`, and an effort above a family's ceiling clamps down to it |
| `model: agy/neon-high` | the rung rides in the id instead, and `--effort` is then omitted (the CLI refuses both) |
| the agent's system prompt | the body of a Custom Agent in a per-run temp workspace, passed with `--add-dir` and named by `--agent` |
| `agent({ schema })` | `--json-schema` on the `AGENTS.md` transport instead (see below) |
| `tools:` / `disallowed_tools:` | the Custom Agent's `tools:` frontmatter — the model is offered only those components (see below) |
| `steer_subagent` | a `PreInvocation` hook that injects the instruction at the next model call |
| `max_turns` | enforced client-side: a wrap-up steer at the limit, a hard stop `graceTurns` later |
| `persist_session` | a sidecar recording the CLI's conversation id; resume uses `--conversation` |
| `isolation: worktree` | the child runs with `cwd` in the worktree copy |

**System prompt.** `agy` has no flag for it, so each run writes a throwaway workspace in the system temp root and passes it as `--add-dir`. By default the instructions become a **Custom Agent** — `<tmp>/pi-subagents-agy-<run>/.agents/agents/pi-<run>.md`, whose body is the prompt and whose `tools:` frontmatter is the enforced tool list — and the run starts with `--agent pi-<run>`. A structured-output run gets `<tmp>/pi-subagents-agy-<run>/AGENTS.md` instead, because a Custom Agent is never offered the `finish` tool a schema is enforced through (see "Structured output"). Exactly one of the two is written, because an `AGENTS.md` OUTRANKS an agent file's body (probed: with both present, the reply was the `AGENTS.md` instruction) and writing both would silently discard the agent's prompt. Either file is discovered from an *added* directory with the run's own cwd elsewhere (probed on 1.5.20). The directory is created in the temp root rather than in your project or your global `~/.gemini/config/`, because discovery is real configuration — a file dropped in either would show up in your own `agy` sessions and in your IDE — and it is removed when the run ends.

**What the child is told.** Only what this CLI can act on. The agent definitions are written for pi, so the agent's own text is rewritten before the prompt is assembled (`dialect.ts`): a section whose heading is about `codemode` is dropped whole, list items describing that sandbox go with their continuation lines, and pi tool prose is restated in Antigravity's own components (`read_file`, `run_command`). The `<active_agent>` marker is removed from the assembled prompt, and pi's own directive files are stripped out of the inherited context. Nothing else is touched — an earlier version ran over the whole prompt and deleted any markdown block mentioning `codemode` or Claude Code, which zeroed the body of a shipped agent whose subject *is* Claude Code plugins and took the environment block with it. Measured on this machine, the `general-purpose` prompt lost about 2 KB of inherited pi directives, and a grep for pi vocabulary across all three default agents comes back empty — no `<active_agent>`, no `codemode` in agent text, no "sub-agent". Nothing here disguises the caller: it deletes text that is simply wrong on this CLI, and what is left is what a hand-written `agy -p` script would say.

A `memory:` frontmatter key is **not applied on this backend**. That block is pi's protocol — a directory, a `MEMORY.md` index, a frontmatter format and a promise that it persists across pi sessions — and a scripted `agy -p` call has none of it, so the child would be asked to maintain a system it cannot see. A run that needs context gets it in the prompt or in the repository. `skills:` still rides along, because that is content rather than a protocol.

Two consequences worth knowing. An agent file's prompt is cheaper than the default agent's (probed: ~3.3k input tokens per turn against ~10.7k), and the `tools:` list it carries restricts what the model is offered, rather than being advice. And configuration is re-applied on every run rather than fixed into the conversation, so the sidecar carries the prompt, the transport and the tool list, and a resume rebuilds the same agent file; without that a continuation silently lost its instructions (probed).

**Measured, so the trade is visible.** From 1.5.17 Google bills a session started through `.agents/agents/*` as a custom-agent request at **4x the quota per token** — closed as intentional, shipped with no changelog entry and left out of `/usage` ([#1890](https://github.com/google-antigravity/antigravity-cli/issues/1890), [#1998](https://github.com/google-antigravity/antigravity-cli/issues/1998)). Measured in print mode on this machine, 1.5.20 and 1.5.22, Google AI Pro, with `agy usage --output-format json` read around batches of `agy -p` runs: the multiplier is **not applied on this transport** — one clean pair gave 0.00004387 of the weekly Gemini window for 3,337 tokens against 0.00013644 for 10,753, i.e. ~1.04x per token with **3.11x less quota and 3.22x fewer tokens per run**. Those are system-prompt figures: a real run also carries the task and any inherited context, so the saving on a whole run is smaller than that. #1890 measured the surcharge through `agy acp`, not print mode. Because Google has called the increase intentional, this backend does not depend on it staying absent: `PI_SUBAGENTS_AGY_TRANSPORT=agents-md` — the only value it recognises, case-insensitively — puts every run, spawn and resume alike, back on the `AGENTS.md` transport. To re-measure after an `agy update`, read `remaining_fraction` from `agy usage --output-format json` before and after a batch.

**Structured output.** `--json-schema` is passed straight through and the parsed object arrives as `structured_output` — **on the `AGENTS.md` transport**. A Custom Agent is not offered `finish`, which is how the CLI enforces a schema: probed on 1.5.22, a schema run through an agent file printed the object four times as prose and left `structured_output` empty. So a run that asks for a schema switches transport automatically, and the two things that used to conflict — schema enforcement and a system prompt — coexist because the prompt travels in the context file instead.

**Permissions and tool policy.** Runs use `--dangerously-skip-permissions`, for the same reason the Claude Code backend does: in print mode there is no human to answer a permission prompt. What an agent may call is restricted by the Custom Agent's `tools:` frontmatter: the model is offered only the components that list declares. Probed by forcing the call — an agent declaring `tools: [read_file]` reported exactly `read_file` and `manage_task`, answered `TOOL_ABSENT` to a direct request for `run_command`, and produced no side effect; the identical prompt with `run_command` declared ran it (`run_command:ACTIVE → DONE`) and wrote the file. Two honest caveats. The CLI's `init` event still advertises its full static catalogue in both runs, so this is a restriction on what the agent is offered inside a `--dangerously-skip-permissions` process, not a sandbox. And a structured-output run cannot use an agent file, so it carries a `## Tool policy` section in its `AGENTS.md` instead — text, not a restriction. The mapping is unchanged:

- **`read`, `write`, `edit`, `bash`** become `read_file`, `write_file`, `edit_file`, `run_command`; `disallowed_tools:` entries are removed from that list, with a pi built-in expanding to every component that provides it.
- **`grep`, `find` and `ls` are the shell.** The CLI registers `find_by_name`, `grep_search` and `list_dir` as deprecated no-op stubs (they exist as names and expose nothing), so those three pi built-ins map to `run_command` — which is also how the CLI's own default agent searches. `tools: read, ls` therefore names `read_file` and `run_command`; `tools: none` says the agent has no components at all.

**Tool rendering.** Antigravity's calls are mapped to their pi equivalents before they become messages (`read_file`→`read`, `write_file`→`write`, `edit_file`→`edit`, `run_command`→`bash`), so tool rows render through pi's own components. The stream carries only a *summary* of each call — a `write_file` step reports its path and not the bytes it wrote — so a row shows what the tool did rather than replaying the file. Tools with no pi counterpart (`search_web`, `manage_task`, `browser_*`, …) keep their own name and render as generic cards.

**Resume** continues the conversation by the CLI's own conversation id, so the CLI keeps the real context. The instructions are written again from the sidecar: a context file is read per run rather than fixed into the conversation, and a continuation that skipped it answered from its own judgement (probed). It requires the original run to have been persisted; a run started with `persist_session: false` reports that plainly.

**Steering works, by a different route.** `steer_subagent` on an `agy/*` agent hands the model an instruction at its next model call. The CLI's stdin cannot do it — a `user` message written mid-turn is queued and answered as a *second* turn with its own `result`, and `control_request` is "not supported yet" — so this backend uses a hook instead: `PreInvocation` fires before every model call, and its `injectSteps` payload is added to the model's context. A steer therefore lands as soon as the tool that was in flight finishes, which is the same "after the current tool execution" contract the Claude Code backend gives. `max_turns` uses the same channel: reaching the limit steers the agent to wrap up, and `graceTurns` turns later the run is stopped.

What no channel here can do is interrupt a tool that is already running — that is what `stop_subagent` is for, and it ends the run.

**Cost** is not reported: a Google AI Pro subscription bills a quota, not tokens, and the CLI prices nothing. Token counts are real (from `step_update.usage`; `result.usage` is cumulative for the conversation and is deliberately not added on top). **Context-window percentage is not shown**, for the same reason as the Claude Code backend.

**Requirements.** `agy` on `PATH` and authenticated (`agy -p 'hi'` should answer). Override the binary with `PI_SUBAGENTS_AGY_BIN`. Print mode waits for a turn to complete by default, which matches a pi subagent; export `PI_SUBAGENTS_AGY_PRINT_TIMEOUT` (e.g. `25m`) if you want the CLI to bound it, and it will then report a partial answer as `print_timeout`.

**On Windows**, the steer channel is inert: hook commands run through `cmd /c`, and the hook is POSIX `sh`. Tool policy is unaffected — it is text in the run's `AGENTS.md`, which is platform-neutral.

### Turning the Antigravity backend off

For a machine without the CLI or without a subscription behind it:

```json
// ~/.pi/agent/subagents.json — this machine (a project's .pi/subagents.json overrides it)
{ "agy": false }
```

Or toggle `/subagents` → Settings → Antigravity, which rewrites that key in whichever file already sets it (the global one when neither does) and never copies it into a project file. Applied live. With the backend off:

- `/subagents` no longer lists the `agy/*` rows.
- Every remaining `agy/*` spec is **refused by name**, wherever it comes from — a frontmatter pin, a `/subagents` default, `Agent({ model: "agy/neon" })`, an already-resolved model object over the RPC bridge, a resumed Antigravity conversation, a workflow `agent()` model or a scheduled job.
- It does **not** fall through to the registry, for the same reason as `claude/*`: a fuzzy match could run a model from a provider you never named.

A registry that defines a real provider called `agy` is untouched.

**Testing.** `PI_SUBAGENTS_AGY_LIVE=1 npx vitest run src/agy/agy.live.test.ts` exercises the real CLI; the default run uses a fake binary and needs no auth.

## Persistent Settings

Runtime tuning values set via `/subagents` → Settings (max concurrency, max foreground concurrency, default max turns, grace turns, nested depth, fallback agent, default join mode, scheduling on/off, scope models on/off, Claude Code backend on/off, Antigravity backend on/off, disable defaults on/off, strict agent files on/off, agent mentions on/off, output transcript on/off, tool description full/compact/custom, widget all/background/off, usage reporting on/off, cost display on/off, model display on/off) persist across pi restarts. Two files, merged on load:

- **Global:** `~/.pi/agent/subagents.json` — your machine-wide defaults. Edit by hand; the `/subagents` menu never writes here, with one exception: a backend switch (`claudeCode`, `agy`) rewrites its own key in whichever file sets it, so a machine-wide switch stays machine-wide (`/subagents` also writes here, for per-agent defaults).
- **Project:** `<cwd>/.pi/subagents.json` — per-project overrides. Written by `/subagents` → Settings and by `/subagents` → Per-agent defaults.

**Precedence:** project overrides global on any field present in both. Missing fields fall back to the hardcoded defaults (max concurrency `10`, max foreground concurrency `0` = unlimited, default max turns unlimited, grace turns `5`, nested depth `2`, join mode `smart`, defaults enabled).

The `agentOverrides` map — `{ "Explore": { model, thinking, enabled } }` — is written by `/subagents` → Per-agent defaults, merged per agent and per field rather than replaced wholesale, and preserved when the `/subagents` → Settings menu rewrites the file. See [Subagent Defaults](#subagent-defaults).

**Nested depth** (`maxSubagentDepth`, default `2`): the hard ceiling on [nested delegation](#nested-subagents), counted from the main session (main = 0, its subagents = 1). `0` or `1` disables nesting project-wide regardless of any agent's `allowed_subagents`. Read when a subagent session is built, so a change applies to agents started after it.

**Fallback agent** (`fallbackSubagent`, default `general-purpose`): the agent used when a caller-supplied `subagent_type` doesn't resolve to exactly one enabled agent — omitted or blank, unknown, disabled, or ambiguous because two agents differ only by case. (`subagent_type` is optional in the tool schema for exactly this reason: a model that leaves it out gets a dispatched agent instead of an argument-validation failure, and the result says which agent it used.) Name any enabled agent to route those calls there instead, or set `none` for **strict**, fail-closed dispatch: the call is refused with an error listing the available types, and nothing spawns. Strict mode matters most for background and scheduled calls, which would otherwise start executing a substituted agent before the caller learns anything. Also settable from `/subagents → Settings → Fallback agent`. The boolean `false` is accepted as a spelling of `none`, because it would otherwise be dropped as the wrong type and silently leave the permissive default in place. Every other value is read as an agent name, so a mistaken `off` fails loudly at dispatch rather than meaning one thing in the settings file and another in the resolver. A fallback agent that is itself unknown or disabled is a misconfiguration and is reported rather than quietly replaced. The tool schema and description quote whichever agent an omitted `subagent_type` reaches, read at registration — dispatch itself reads the setting live, so a change is honoured immediately while the prompt wording catches up on the next pi session. Note the default is unchanged and stays permissive by design: with `disableDefaultAgents` and no `general-purpose` of your own, an unresolvable type still resolves to a built-in config carrying *all* tools — set `none` (or name one of your own agents) to close that.

**Strict agent files** (`strictAgentFiles`, default `false`): when on, an unreadable or unparseable [agent file](#custom-agents) aborts extension load at startup and names the file, instead of being skipped with a warning — so a checked-in `.pi/agents/` can't silently fall through to a same-named agent from another location. Startup only: the mid-session reload that runs on each `Agent` call keeps warning either way, since a bad edit shouldn't kill a session on an unrelated spawn. Also settable from `/subagents → Settings → Strict agent files`.

**Disable defaults** (`disableDefaultAgents`, default `false`): when on, the three built-in agents (general-purpose, Explore, Plan) are not registered — only your project/global custom agents are advertised and spawnable. User-defined agents are unaffected, including ones that override a default by name. The Agent tool's type list updates on the next pi session (the tool schema is registered at startup).

**Agent mentions** (`agentMentions`, default `"model"`): whether [`@handle message`](#agent-mentions) at the prompt addresses that subagent instead of the main model — messaging, resuming or starting it — and whether `@` offers agents alongside pi's file completion. `"model"` and `"direct"` differ only in [who starts an agent that isn't running](#starting-a-new-agent): an off-screen clone of this conversation, via a `<system-reminder>` and a real `Agent` call, or this extension, immediately and with no model call. Messaging and resuming are direct in both. `"off"` gates all three actions plus the suggestion list, so `@` means only "attach a file" again and every `@…` prompt reaches the main model verbatim. Toggle via `/subagents → Settings → Agent mentions`; applied live. The booleans this setting used to take are still read — `true` as `"model"`, `false` as `"off"`.

**Background by default** (`backgroundByDefault`, default `true`): what an `Agent` call that doesn't say means. On — following Claude Code — the agent runs detached, the call returns its ID immediately, and a completion notification carries a preview of the result (`get_subagent_result` for the full text). Set `false` to restore the previous behaviour, where an unqualified spawn blocked the turn and returned its output inline. An explicit `run_in_background` on the call, or in an agent file's frontmatter, overrides this in both directions; the setting only decides what "unspecified" means. **Top-level only** — a nested spawn (an agent spawning its own) always defaults to foreground, because a detached child is stopped when its parent settles and has no notification path of its own. Toggle via `/subagents → Settings → Background by default`; applied live.

**Remember agents** (`rememberAgents`, default `true`): whether subagents persist their pi session, which is what lets [`@handle`](#agent-mentions) reopen an agent's conversation after its in-memory record has been evicted. Two visible consequences of the default: top-level subagents write a session file, and they nest under the session that spawned them in pi's `/resume`. Agents spawned by another agent are excluded — they get no handle, so nothing could reopen their transcript. A custom agent's `persist_session` frontmatter overrides this per agent, in both directions. Toggle via `/subagents → Settings → Remember agents`; with it off, handles expire with their record (roughly ten minutes past completion) and `@explore` then starts a fresh agent rather than resuming — the behaviour before this setting existed.

**Output transcript** (`outputTranscript`, default `true`): the project/global default for writing each subagent's `.output` transcript. Toggle via `/subagents → Settings → Output transcript`, or set `false` in `subagents.json` to make transcripts opt-in project-wide — useful when run transcripts shouldn't sit on disk for backup or DLP tooling to pick up. A custom agent's `output_transcript` frontmatter overrides this per agent. Applied live at spawn time. Governs only the transcript, not `persist_session`, worktree commits, or memory files.

**Worktree isolation** (`worktreeIsolation`, default `true`): whether `isolation: "worktree"` may create a worktree at all. Toggle via `/subagents → Settings → Worktree isolation`, or set `false` in `subagents.json` on a repo where a copy costs too much time or disk. Off, the `Agent` tool's `isolation` parameter is dropped from the schema entirely and the bullet describing it leaves the tool description with it — nothing to pass, and no context spent describing it — and worktrees are refused on every other path too (agent files, scheduled jobs, cross-extension RPC). The `/subagents` agent-file generator stops offering the `isolation:` frontmatter field too, so a generated agent can't bake in a request that would be refused. A requested worktree is downgraded to a normal run rather than failing the call, since declining one is the point; there is deliberately no note on the result, which is exactly why the prose has to go when the parameter does. The refusal applies immediately; the parameter and its prose appear or disappear on the next pi session. See [Turning worktrees off](#turning-worktrees-off).

**Claude Code backend** (`claudeCode`, default `true`): whether a `claude/*` model may select the [Claude Code backend](#claude-code-backend). Set `false` on a machine that cannot run the external `claude` CLI — the same Claude models are then reached through a provider pi serves instead (Copilot, Anthropic, Bedrock), chosen per agent in `/subagents`. Off, `/subagents` stops offering the `claude/*` rows, and any surviving spec is refused with a message naming this switch rather than being fuzzy-matched to a lookalike model from another provider. A registry that defines a real provider called `claude` is unaffected — that is an ordinary pi provider, not this backend. Toggle via `/subagents → Settings → Claude Code`; applied live. Unlike the settings above it is **not** written with this snapshot — that would copy the merged value into the project file and freeze today's default there — so the toggle rewrites the key in the file that already sets it (global when neither does).

**Report usage to session** (`reportUsage`, default `false`): whether subagent spend is added to *this* session's own totals. Subagents run in their own pi sessions, so by default pi's footer, statusline and `/cost` count only what the main model spent — a session that delegated most of its work reads as nearly free. Turn it on and each `Agent` / `get_subagent_result` / `steer_subagent` result carries the spend accumulated since the last one, which pi folds into `getSessionStats()`; `/cost` attributes it to the **Tools/summaries** bucket. Toggle via `/subagents → Settings → Report usage to session`; applied live.

Three things worth knowing about the numbers. Every token component is reported, `cacheRead` included — the cached prefix genuinely is re-read and re-billed on every call, and pi counts it the same way for the session's own messages, so withholding it would make a subagent's rows count differently from every other row in one total. (The extension's *own* token displays still leave it out, which is a different question: there it inflates a reading of how much work was done.) Cost is pi's own per-message figure, priced from the model's listed rates; a model pi has no rates for contributes zero rather than an estimate. And the context-window percentage is untouched: pi derives it from assistant messages alone, so a delegating session's context doesn't appear to fill up faster. Agents that finish in the background have no tool result of their own to ride on, so their spend is carried by the next one you make — the footer catches up on the following call, not the moment they finish.

**Show cost** (`showCost`, default `false`): whether the subagent surfaces print an estimated cost beside their stats — the [fleet view](#fleetview) (running *and* finished rows), the conversation viewer, foreground results, `get_subagent_result`, and completion notifications:

```text
├─ ⠹ Explore (haiku4.5/H)  inspect code · ↻3 · ~$0.0042 · 4.1s
✓ Explore (haiku4.5/H)  inspect code · ↻8 · ~$0.0181 · 12.3s
```

Each background agent's completion notification shows that agent's own token and cost figures.

The `~` marks it as pi's estimate rather than a billed figure. **A cost is shown only when there is one to show:** a model pi has no pricing data for reports zero, and `$0.00` beside its tokens would say the run was measured and found free rather than never measured — so nothing is printed at all, on every surface. For the same reason a real cost too small to render reads `<$0.0001`. Figures keep cents at minimum and four decimals at most (`~$0.0042`, `~$0.05`, `~$1.24`) — rounding everything to cents would print the same number for runs that differed fourfold.

Independent of `reportUsage`: this one is what you read, that one is what your session counts. Toggle via `/subagents → Settings → Show cost`; applied live.

**Show model** (`showModel`, default `false`): whether the fleet view tags each row's name with the model driving the agent and the thinking level it is running at, on running *and* finished rows:

```text
├─ ⠹ Agent (DSv4Pro/H)  fixing the parser · ↻3 · 45% · 4.1s
```

The model is squeezed onto the row (`DeepSeek V4 Pro` → `DSv4Pro`, `GLM-5.3-Flash` → `GLM5.3Flash`, `Kimi K3` → `K3`) and the level is one of `L`, `M`, `H`, `XH`, `MX` (`minimal` folds into `L`; a model with thinking off reads `off`).

The tag takes the place of the prompt-mode label, so with the setting on an append-mode agent reads `Agent (DSv4Pro/H)` where it would have read `Agent (twin)`; with it off the mode label comes back. The other surfaces show the pair either way: the `Agent` tool result names the model beside its tags, and the conversation viewer's `↳` row spells out the canonical `provider/model-id`.

Both places report what the run *actually* used, read back from the child session once pi has resolved its defaults and clamped the level to what the model supports — not what the call asked for. Where those differ, the request is kept beside the effective value rather than dropped, whether pi clamped it or an agent file's frontmatter outranked it:

```text
  ↳ anthropic/claude-haiku-4-5 · thinking: low (asked max) · background
```

Toggle via `/subagents → Settings → Show model`; applied live.

**Conversation viewer rendering:** the overlay renders with pi's own transcript components — the same `UserMessageComponent` / `AssistantMessageComponent` / `ToolExecutionComponent` the main chat uses — so assistant text is Markdown, tool calls use their built-in renderers (read headers, edit diffs, `$ command` blocks), and tool output is collapsed to a preview. Click a tool block to expand just that one, or press `Ctrl+T` in the viewer to expand or collapse all tool/bash output. Earlier versions had a `viewerMarkdown` setting; it is gone, because the viewer is no longer a separate renderer.

**Workflows** (`workflowsEnabled`, default `true`): the master switch for scripted workflows. Toggle it via `/subagents → Settings → Workflows`, or set it in `subagents.json`. Off, the `SubagentWorkflow` tool is never registered — the model is not told the feature exists and cannot call it, so it costs no tool-spec context — the `/subagents → Workflows` entry is hidden, and `--subagents-workflow-file` refuses with a pointer to the setting rather than doing nothing. Read at extension load, so it applies on the next pi session; runs already in flight are left alone.

Leaving it unset is not quite the same as `true`. Unset means *auto*: on, unless another extension already provides a workflow tool, in which case this one warns and stands down for the session. Two orchestrators in one tool spec is a worse default than none — the model has to guess which to call and pays for both descriptions to find out — and the extension that was installed on purpose is the one that should survive. Setting `workflowsEnabled` explicitly pins the answer: `true` keeps ours whatever else is loaded, `false` is off regardless.

The match is on the exact tool names `Workflow` (Claude Code's) and `SubagentWorkflow` (ours), never a substring, so a `list_workflows` or `github_workflow_run` from some CI integration does not silently take the feature down. The check runs at `session_start` and nowhere earlier, because `getAllTools` throws during extension loading and load order means a check at registration time could not see an extension that has not loaded yet — so the tool is registered first and withdrawn from the active set through `setActiveTools`, which rebuilds the system prompt before any turn runs. When the other extension took the `SubagentWorkflow` name itself, pi's first-registration-wins rule already dropped ours, so there is nothing to withdraw and only the menu and the CLI flag come down.

**Tool description** (`toolDescriptionMode`, default `"full"`): which Agent tool description the LLM sees. `"full"` is the rich Claude Code-style prompt (~1,400 tokens with the default agents); `"compact"` is ~75% smaller — one-line agent type list, terse usage notes — for small/local models where tool-spec tokens are expensive. Per-option details stay in the parameter descriptions in every mode (the parameter schema is never customizable). Applies on the next pi session.

`"custom"` registers your own description from `<cwd>/.pi/agent-tool-description.md` (project) or `<agentDir>/agent-tool-description.md` (global; project wins). The file is read once at tool registration, so edits also apply on the next pi session. Dynamic parts stay live via placeholders — a static agent list would go stale the moment you add a custom agent:

```markdown
Launch an autonomous agent. Available types:
{{typeList}}

Custom agents live in .pi/agents/ or {{agentDir}}/agents/.
```

Placeholders: `{{typeList}}` (full per-agent descriptions), `{{compactTypeList}}` (first sentence each), `{{agentDir}}`, `{{modelSpec}}` (the `agent()` `model` clause — the external-CLI prefixes, naming only the backends this machine has switched on) and `{{isolationGuideline}}` (expands with its own leading newline + `- ` bullet when [worktree isolation](#turning-worktrees-off) is on — place it directly after your last rule line; empty when it is off). Unknown placeholders are left verbatim with a stderr warning; a missing or empty file falls back to `"full"` with a warning. Note the usual trust umbrella: a project-level file shapes the orchestrator's prompt, same as project agents and extensions do.

**Starting point:** copy [`examples/agent-tool-description.md`](examples/agent-tool-description.md) — it reproduces the default full description exactly (a CI test keeps it in sync), so you can trim from a known-good baseline instead of writing from scratch.

**Example — global defaults for a beefy machine:**

```bash
mkdir -p ~/.pi/agent
cat > ~/.pi/agent/subagents.json <<'EOF'
{
  "maxConcurrent": 16,
  "graceTurns": 10
}
EOF
```

Every project now starts with concurrency 16 and grace 10, without ever touching the menu. Individual projects can still override via `/subagents` → Settings.

**Failure behavior:** missing file is silent; malformed JSON logs a `[pi-subagents] Ignoring malformed settings at …` warning to stderr; invalid/out-of-range field values are dropped per-field; write failures downgrade the `/subagents` toast to a warning with `(session only; failed to persist)`.

## Events

Agent lifecycle events are emitted via `pi.events.emit()` so other extensions can react:

| Event | When | Key fields |
|-------|------|------------|
| `subagents:created` | `Agent`-tool background spawn, or a detached resume — **not** cross-extension RPC, scheduler, or `@handle` spawns, which are first seen at `subagents:started` | `id`, `type`, `description`, `isBackground` (always `true`) |
| `subagents:started` | Agent transitions to running (including queued→running) | `id`, `type`, `description` |
| `subagents:completed` | Agent finished successfully (background and foreground) | `id`, `type`, `description`, `status`, `durationMs`, `tokens` (display total, `{ input, output, total }` — see the note below), `usage` (the run's spend as a pi `Usage`: token components including `cacheRead`, plus `cost.total` in USD; absent when nothing was spent), `toolUses`, `result` |
| `subagents:failed` | Agent errored, stopped, or aborted (background and foreground) | identical payload to `subagents:completed` — both are built by the same formatter, so `error` and `status` are present on that row too, just empty |
| `subagents:steered` | Steering message accepted — fires for a *queued* steer as well as a delivered one | `id`, `message` |
| `subagents:compacted` | Agent's session successfully compacted | `id`, `type`, `description`, `reason` (`"manual"` / `"threshold"` / `"overflow"`), `tokensBefore`, `compactionCount` |
| `subagents:scheduled` | Schedule lifecycle change | `{ type: "added" \| "removed" \| "updated" \| "fired" \| "error", … }` (job/agentId/error fields per type) |
| `subagents:scheduler_ready` | Scheduler bound to session, enabled jobs armed | `sessionId`, `jobCount` |
| `subagents:ready` | RPC handlers registered and armed — fired on session start; not emitted in a session that excludes pi-subagents | `{}` (empty object) |
| `subagents:settings_loaded` | Persisted settings applied at extension init | `settings` (merged global + project) |
| `subagents:settings_changed` | `/subagents` → Settings mutation was applied | `settings`, `persisted` (`boolean` — `false` on write failure) |

The four agent-lifecycle events — `subagents:started`, `:completed`, `:failed`, `:compacted` — are emitted for **top-level agents only**. Nested subagents and a workflow's children emit nothing at all; they report through the parent or workflow that owns them.

**A workflow run is itself announced on those channels.** `subagents:started` fires when the run starts, and `subagents:completed` or `subagents:failed` when it settles. The payload has `id` and `runId` (both the `wf_…` run id), `type` and `mode` (both `"workflow"`), and `description` (the workflow's name). The settle payload adds `status` (`completed`, `failed` or `killed`), `durationMs`, `tokens`, `toolUses` and `error` when there is one. A killed run settles as `subagents:failed`, the way a stopped agent does. A paused run emits nothing, because it is still going to resume. Hosts that track running work, such as the cache keep-alive, pi-codex-goal's background-work tracker and Orca's status pane, see a workflow as live for its whole run.

`tokens.total` = `input + output + cacheWrite`. `cacheRead` is excluded — each turn's `cacheRead` is the cumulative cached prefix re-read on that one API call, so summing per-message would over-count it as a measure of work done. Use `contextUsage.percent` (surfaced as `(NN%)` in the fleet view) for current context size.

`usage` answers the other question — what was billed — and so does include `cacheRead`, because the prefix really is re-read and re-charged on every call. It is a pi `Usage`, the same shape pi puts on `ToolResultEvent` and `AssistantMessage`, so `usage.cost.total` is where a listener already expects the money and anything pi adds to `Usage` arrives without a change here. Neither field derives from the other; `tokens` is a view model, `usage` is the data.

## Cross-Extension RPC

Other pi extensions can spawn and stop subagents programmatically via the `pi.events` event bus, without importing this package directly.

All RPC replies use a standardized envelope: `{ success: true, data?: T }` on success, `{ success: false, error: string }` on failure.

**Full reference:** [`docs/rpc.md`](https://github.com/tintinweb/pi-subagents/blob/master/docs/rpc.md) — the complete spawn-option surface (including the fields that are silently stripped), every error string, the completion-notification race, the `Symbol.for("pi-subagents:manager")` registry, and what protocol version `2` does and does not promise. [`tintinweb/pi-tasks`](https://github.com/tintinweb/pi-tasks) is the reference implementation.

### Discovery

Listen for `subagents:ready` to know when RPC handlers are available:

```typescript
pi.events.on("subagents:ready", () => {
  // RPC handlers are registered — safe to call ping/spawn/stop
});
```

`subagents:ready` fires only when pi-subagents is actually loaded **and bound** in the current session. A session that excludes it (via an agent's `extensions:`) emits no `subagents:ready` and does not answer the RPC channels — exactly as if pi-subagents were not installed. Treat "no `subagents:ready`" as "not available here" and give discovery a timeout rather than waiting indefinitely.

### Ping

Check if the subagents extension is loaded and get the protocol version:

```typescript
const requestId = crypto.randomUUID();
const unsub = pi.events.on(`subagents:rpc:ping:reply:${requestId}`, (reply) => {
  unsub();
  if (reply.success) console.log("Protocol version:", reply.data.version);
});
pi.events.emit("subagents:rpc:ping", { requestId });
```

### Spawn

Spawn a subagent and receive its ID:

```typescript
const requestId = crypto.randomUUID();
const unsub = pi.events.on(`subagents:rpc:spawn:reply:${requestId}`, (reply) => {
  unsub();
  if (!reply.success) {
    console.error("Spawn failed:", reply.error);
  } else {
    console.log("Agent ID:", reply.data.id);
  }
});
pi.events.emit("subagents:rpc:spawn", {
  requestId,
  type: "general-purpose",
  prompt: "Do something useful",
  options: { description: "My task", isBackground: true },
});
```

`options` is the manager's spawn-option object, not the `Agent` tool's parameter schema — the background flag is `isBackground`, and the tool's snake_case `run_in_background` is forwarded verbatim and ignored. Every RPC spawn returns its id immediately and runs detached either way; `isBackground: true` is what makes the agent occupy one of the `maxConcurrent` slots (and queue behind them when they are full). It does not affect `subagents:created`, which is never emitted for an RPC spawn at all — the first event you see for one is `subagents:started`. Leaving it unset starts the agent immediately regardless of the limit. `maxConcurrentForeground` never applies here whatever `isBackground` says: it bounds only spawns a caller is blocking on inline, and every RPC spawn is detached. A top-level RPC spawn renders in the fleet view while it runs, with the same live tool activity and turn counter an `Agent`-tool spawn gets — only an explicit `isBackground: false` is dropped by the default `background` mode, the way a foreground `Agent` call is. Nested spawns stay hidden from both.

`options.model` accepts either a `Model` object (e.g. `ctx.model`) or a `"provider/modelId"` string — strings are resolved against `ctx.modelRegistry` at the RPC boundary, so cross-extension callers can forward serializable values without losing auth context. Resolution is fuzzy, so a bare `"sonnet"` can land on a provider you never named: with [Model Scope](#model-scope) on, an override that resolves outside `enabledModels` is refused with an error envelope listing the allowed models, exactly as a caller-supplied `Agent({ model })` is. `null` means unset — the agent inherits, same as omitting the field.

`options.cwd` (absolute path to an existing directory — anything else returns an error envelope; `null` means unset) runs the agent in a different working directory than the parent session. Its tools operate there and the prompt's environment block describes it, but **`.pi` config still loads from the parent session's project** — the target directory's `.pi` extensions never execute, and its agents/skills/settings are not picked up. Combined with `isolation: "worktree"`, the worktree is created *from* the target directory's repo, the agent works at the equivalent subdirectory inside the copy (a monorepo-package cwd stays scoped to that package), and the resulting `pi-agent-*` branch lands in that repo — the completion message names it. On session end, worktree registrations are pruned in every repo that received one; only a hard crash can leave a stale entry (then: `git worktree prune` in the target repo). Agents with `memory:` keep reading/writing the parent project's memory.

### Stop

Stop a running agent by ID:

```typescript
const requestId = crypto.randomUUID();
const unsub = pi.events.on(`subagents:rpc:stop:reply:${requestId}`, (reply) => {
  unsub();
  if (!reply.success) console.error("Stop failed:", reply.error);
});
pi.events.emit("subagents:rpc:stop", { requestId, agentId: "agent-id-here" });
```

### Consume

Say that an agent's result has been shown to the model, so its completion notification is not delivered on top of it:

```typescript
pi.events.emit("subagents:rpc:consume", { requestId: crypto.randomUUID(), agentId: "agent-id-here" });
```

This is the bus-side half of what `get_subagent_result` does when it returns a result. A caller that joins an agent on `subagents:completed` and reports the result itself should consume it — otherwise the notification lands after the parent has already answered, costing a turn to dismiss. Fire-and-forget is the intended use: the reply carries nothing to act on, and the channel is outside the `subagents:rpc:ping` version handshake, so a caller can send it unconditionally and an older extension that has no handler simply keeps notifying. Consuming a running or unknown agent is refused (`success: false`) and changes nothing — a running agent has no result to have been read, and its notification is still the caller's only signal that it finished.

Reply channels are scoped per `requestId`, so concurrent requests don't interfere.

## Persistent Agent Memory

Agents can have persistent memory across sessions. Set `memory` in frontmatter to enable:

```yaml
---
memory: project   # project | local | user
---
```

| Scope | Location | Use case |
|-------|----------|----------|
| `project` | `.pi/agent-memory/<name>/` | Shared across the team (committed) |
| `local` | `.pi/agent-memory-local/<name>/` | Machine-specific (gitignored) |
| `user` | `<agentDir>/agent-memory/<name>/` (default `~/.pi/agent/agent-memory/`, honors `PI_CODING_AGENT_DIR`) | Global personal memory |

The `user` scope previously hardcoded `~/.pi/agent-memory/`. If that legacy directory exists for an agent and the new location doesn't, it keeps being used — existing memories aren't orphaned.

Memory uses a `MEMORY.md` index file and individual memory files with frontmatter. Agents with write tools get full read-write access. **Read-only agents** (no `write`/`edit` tools) automatically get read-only memory — they can consume memories written by other agents but cannot modify them. This prevents unintended tool escalation.

The `disallowed_tools` field is respected when determining write capability — an agent with `tools: write` + `disallowed_tools: write` correctly gets read-only memory.

## Worktree Isolation

Set `isolation: worktree` to run an agent in a temporary git worktree:

```
Agent({ subagent_type: "refactor", prompt: "...", isolation: "worktree" })
```

The agent gets a full, isolated copy of the repository. The worktree directory is removed on completion either way — what differs is whether a branch is left behind:
- **No changes:** worktree is cleaned up automatically, no branch
- **Changes made:** changes are committed to a new branch (`pi-agent-<id>`), and the result names the branch and the `git merge` command for it. The branch is the only artifact — the worktree path is gone, so nothing points into it
- **Agent committed its own work:** the branch is created at the agent's HEAD, preserving its commits (uncommitted leftovers are committed on top first)

The agent's system prompt names the worktree as an isolated copy and tells it to work only there, even if other instructions name the main checkout — otherwise an inherited parent prompt or a task prompt mentioning the project path walks it straight back out of the copy. This is a directive, not a sandbox: an agent with shell access can still `cd` out, so don't rely on `isolation` alone to protect the main checkout.

The automatic preservation commit uses `--no-verify`, so local pre-commit hooks can't block it — the commit is local-only and never pushed, and pre-push/server-side hooks still apply.

If the worktree cannot be created (not a git repo, no commits, or `git worktree add` fails), the `Agent` call fails with a clear error instead of running unisolated — `isolation: "worktree"` is a strict guarantee, not a hint. The call is reported as a failed tool call, not as a subagent that ran and returned that message, so the model doesn't retry it as if the agent had merely reported a problem. Initialize git and commit at least once, or omit `isolation`.

A worktree is a *copy*, so the agent cannot see uncommitted or staged changes in the main checkout. Never use it to review a working-tree or staged diff: the agent finds an empty `git diff` and reports nothing wrong.

### Turning worktrees off

Three levers, from narrowest to broadest:

- **Per call** — omit `isolation`, or pass `isolation: "off"`. The explicit value exists because some models fill every optional parameter they are offered; with `worktree` as the only legal value they had no way to decline one (#231, #184).
- **Per agent** — `isolation: off` in an agent file. Frontmatter is authoritative, so this refuses a worktree even when the caller passes `isolation: "worktree"` — the only way to override a caller.
- **Per project** — `"worktreeIsolation": false` in `subagents.json`. The `Agent` tool's `isolation` parameter disappears from the schema entirely, along with the usage-note bullet that describes it (so it costs the model no context and cannot be passed), and worktree creation is refused on every other path too: agent files, scheduled jobs, and cross-extension RPC. The `/subagents` generator also stops offering `isolation:` when writing a new agent file. Use it on a repo large enough that a copy costs real time and disk. The schema and the description are both built at tool registration, so they appear or disappear in the next pi session; the refusal itself takes effect immediately.

  Schema and prose are gated together on purpose. Leaving the bullet in would teach the model to pass a field that is no longer declared — accepted silently, then dropped — and since a refused worktree carries no note on the result, the model would have every reason to go on reporting a `pi-agent-*` branch that was never created. A custom tool description should use the `{{isolationGuideline}}` placeholder rather than hardcoding the bullet, for the same reason.

## Skill Preloading

Skills can be preloaded by name and injected into the agent's system prompt:

```yaml
---
skills: api-conventions, error-handling
---
```

**Discovery roots** (checked in this order, first match wins):

| Scope | Path | Source |
|---|---|---|
| Project | `<cwd>/.pi/skills/` | Pi-standard |
| Project | `<cwd>/.agents/skills/` | [Agent Skills spec](https://agentskills.io/integrate-skills) |
| User | `$PI_CODING_AGENT_DIR/skills/` (default `~/.pi/agent/skills/`) | Pi-standard |
| User | `~/.agents/skills/` | [Agent Skills spec](https://agentskills.io/integrate-skills) |
| User | `~/.pi/skills/` | Legacy (pre-Pi) |

**Per root, a skill named `foo` resolves to the first of:**

- `<root>/foo.md` — flat file at the top level
- `<root>/foo/SKILL.md` — directory skill (top-level)
- `<root>/*/.../foo/SKILL.md` — directory skill, found by recursive descent

Recursion skips dotfile directories and `node_modules`. A directory that itself contains a `SKILL.md` is treated as a single skill — we don't descend into it. Traversal is byte-order sorted for deterministic resolution across filesystems.

**Security:** symlinks are rejected at every layer (root, flat file, skill directory, `SKILL.md` inside a skill directory) — intentional deviation from Pi, which follows symlinks. Skill names with path-traversal characters (`..`, `/`, `\`, spaces, leading dot, >128 chars) are rejected.

## Tool Denylist

Block specific tools from an agent even if extensions provide them:

```yaml
---
tools: read, bash, grep, write
disallowed_tools: write, edit
---
```

This is useful for creating agents that inherit extension tools but should not have write access.

## Architecture

```
docs/                 # Long-form guides (shipped to npm; README links out to them)
  workflows.md        # SubagentWorkflow: writing, editing, saving and re-running scripts
  rpc.md              # Cross-extension integration: pi.events, subagents:rpc:*, manager registry
examples/
  workflows/          # Runnable examples, executed by test/workflow-examples.test.ts
  agent-tool-description.md
test/                 # vitest suite; e2e/ and perf/ subdirectories
src/
  index.ts            # Extension entry: tool/command registration, /subagents menu, rendering
  types.ts            # Type definitions (AgentConfig, AgentRecord, etc.)

  # Agent registry
  default-agents.ts   # Embedded default agent configs (general-purpose, Explore, Plan)
  custom-agents.ts    # Load user-defined agents from .pi/agents/, .agents/agents/, and global agents
  agent-types.ts      # Unified agent registry (defaults + user), tool name resolution
  agent-file-toggle.ts # Locate/edit an agent's .md: enabled: toggle, eject to frontmatter
  agent-color.ts      # Claude Code/Agency Agents name color parsing and badge rendering

  # Execution
  agent-runner.ts     # Session creation, execution, graceful max_turns, steer/resume
  agent-manager.ts    # Agent lifecycle, concurrency queue, completion notifications

  # Claude Code backend (a `claude/*` model runs via the `claude` CLI)
  claude-code/
    model.ts          # `claude/*` spec recognition + the synthetic pi Model that selects it
    runner.ts         # CLI spawn, stdin control channel, args, run assembly
    protocol.ts       # `stream-json` wire types and line parser
    translate.ts      # Claude Code events -> pi messages (+ usage, turns, nesting)
    tools.ts          # Claude Code tool names/args -> their pi equivalents
    session.ts        # AgentSession-shaped façade read by the widget/viewer/usage
  nested-tools.ts     # Delegation tools handed to subagents (nested spawn/collect/steer)
  child-context.ts    # AsyncLocalStorage flag marking work done for a child session
  abortable.ts        # Race a wait against Esc without cancelling the background child
  group-join.ts       # Tracks smart-join batches; completion notices are delivered immediately
  status-note.ts      # Honest status note + salvaged partial output for non-normal outcomes
  usage.ts            # Token usage shapes, accumulators, session-stats readers

  # Invocation surface
  invocation-config.ts # Shared tool-parameter schemas (isolation, join, thinking, ...)
  model-resolver.ts   # Model resolution: exact provider/modelId with fuzzy fallback
  enabled-models.ts   # Read pi's enabledModels settings (project over global)
  model-scope.ts      # scopeModels allowlist policy, shared by top-level and nested tools
  mention.ts          # `@handle message` grammar: suggestion triggers and send parsing
  mention-clone.ts    # Run a mention's turn in a cloned conversation, off the main chat
  cross-extension-rpc.ts # RPC handlers for cross-extension spawn/ping via pi.events

  # Scheduling
  schedule.ts         # SubagentScheduler: cron / +10m / interval / ISO dispatch
  schedule-store.ts   # PID-locked, session-scoped, atomic schedule persistence

  # Context & environment
  memory.ts           # Persistent agent memory (resolve, read, build prompt blocks)
  skill-loader.ts     # Preload skills (Pi-standard + Agent Skills spec layouts)
  output-file.ts      # Streaming output file transcripts for agent sessions
  worktree.ts         # Git worktree isolation (create, cleanup, prune)
  prompts.ts          # Config-driven system prompt builder
  context.ts          # Parent conversation context for inherit_context
  settings.ts         # Persistent settings (~/.pi/agent/subagents.json + .pi/subagents.json)
  env.ts              # Environment detection (git, platform)

  workflow/
    meta.ts           # Extract and validate a script's pure-literal `meta` block
    worker-source.ts  # The sandbox: vm context, determinism prelude, script globals
    runtime.ts        # Worker lifecycle, RPC bridge, semaphore, caps, gate/resume
    progress.ts       # Progress event log and every derived view of it (pure)
    host.ts           # WorkflowHost adapter over AgentManager
    task.ts           # local_workflow task record and batched progress updates
    tool-description.ts # Model-facing description carrying the orchestration patterns
  ui/
    agent-widget.ts       # Row builders + rendering primitives shared by the fleet view and viewer
    fleet-list.ts         # Below-editor live fleet view + FleetView navigation
    conversation-viewer.ts # Live conversation overlay for viewing agent sessions
    viewer-keys.ts        # Viewer scroll keys resolved through user keybindings
    agent-mention.ts      # `@` roster (running, resumable, and startable agents) + popup rows
    schedule-menu.ts      # /subagents → Scheduled jobs submenu
    select-item.ts        # Collision-safe ctx.ui.select wrapper (numbered rows)
    workflow-card.ts      # Inline workflow card (tool result and session entry)
    workflow-dialog.ts    # /subagents → Workflows tree inspector
```

## License

MIT — [tintinweb](https://github.com/tintinweb)
