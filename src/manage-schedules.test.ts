/**
 * manage-schedules.test.ts — the model's one scheduled-work door.
 *
 * What is pinned here is the *policy*, not the internals:
 *   - it is the only door: the Agent tool declares no `schedule` param, and a
 *     stale caller that still sends one is told where the door moved instead of
 *     silently spawning an agent now.
 *   - every verb works on both homes (cold scheduler row, live `/loop` entry),
 *     because a door that can arm a job but not change, fire, pause or cancel it
 *     is what makes a model narrate commands at the user instead of acting.
 *   - an id that names nothing is reported with the way to find a real one.
 *
 * The live half is exercised against a stand-in for `/loop` speaking the same
 * wire (`loop:rpc:schedules:*`); `tests/loop.test.mjs` covers the real side.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import extension from "./index.js";
import { LIVE_CREATE, LIVE_LIST, LIVE_REMOVE, LIVE_RUN, LIVE_UPDATE } from "./schedule-live-rpc.js";

// The machine's own `~/.pi/agent/subagents.json` must not decide what these cases
// assert: with the real one, an `agentOverrides` entry for general-purpose broke
// "fires one now without disarming its schedule" — a failure that looked
// pre-existing for weeks and is 20/20 with the agent dir isolated.
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "schedules-agentdir-"));

type LiveJob = {
  id: string;
  prompt: string;
  mode: "fixed" | "dynamic";
  intervalMs?: number;
  nextAt?: number;
  runs: number;
  paused: boolean;
};

type ToolResult = { content: Array<{ type: string; text: string }> };

type Harness = {
  tools: Map<string, { name: string; parameters: any; execute: (id: string, params: any) => Promise<ToolResult> }>;
  call: (action: string, params?: Record<string, unknown>) => Promise<string>;
  live: Map<string, LiveJob>;
  cwd: string;
  stop: () => void;
};

/** `25m` → 1_500_000. The stand-in only needs the forms these tests use. */
function intervalMs(text: string): number | undefined {
  const match = /^(\d+)([smhd])$/.exec(text.trim());
  if (!match) return undefined;
  const unit: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
  return Number(match[1]) * unit[match[2]];
}

async function harness(options: { live?: boolean } = {}): Promise<Harness> {
  const cwd = mkdtempSync(join(tmpdir(), "pi-manage-schedules-"));
  const tools = new Map<string, any>();
  const handlers = new Map<string, (event: unknown, ctx: unknown) => Promise<void>>();
  const busHandlers = new Map<string, Set<(data: unknown) => void>>();
  const live = new Map<string, LiveJob>();
  const liveLoaded = options.live !== false;

  const bus = {
    on(event: string, fn: (data: unknown) => void) {
      const set = busHandlers.get(event) ?? new Set();
      set.add(fn);
      busHandlers.set(event, set);
      return () => set.delete(fn);
    },
    emit(event: string, data: any) {
      if (!event.startsWith("loop:rpc:schedules:")) {
        for (const fn of busHandlers.get(event) ?? []) fn(data);
        return;
      }
      // No live extension in this session: the request goes unanswered, which
      // is what the client's timeout reports as "/loop is not loaded".
      if (!liveLoaded) return;
      const reply = (payload: unknown) => {
        for (const fn of busHandlers.get(`${event}:reply:${data.requestId}`) ?? []) fn(payload);
      };
      const job = data.jobId ? live.get(data.jobId) : undefined;
      if (event === LIVE_LIST) return reply({ success: true, data: { jobs: [...live.values()] } });
      if (event === LIVE_CREATE) {
        const ms = intervalMs(data.schedule);
        if (ms === undefined) return reply({ success: false, error: `"${data.schedule}" is not an interval.` });
        const id = `live${live.size + 1}`;
        live.set(id, { id, prompt: data.prompt, mode: "fixed", intervalMs: ms, nextAt: Date.now(), runs: 0, paused: false });
        return reply({ success: true, data: { id, intervalMs: ms, nextAt: Date.now() } });
      }
      if (!job) return reply({ success: false, error: `No live loop with id "${String(data.jobId)}".` });
      if (event === LIVE_UPDATE) {
        const changed: string[] = [];
        if (typeof data.schedule === "string") {
          const ms = intervalMs(data.schedule);
          if (ms === undefined) return reply({ success: false, error: `"${data.schedule}" is not an interval.` });
          if (ms !== job.intervalMs) {
            job.intervalMs = ms;
            changed.push("schedule");
          }
        }
        if (typeof data.prompt === "string" && data.prompt !== job.prompt) {
          job.prompt = data.prompt;
          changed.push("prompt");
        }
        if (typeof data.paused === "boolean" && data.paused !== job.paused) {
          job.paused = data.paused;
          changed.push(data.paused ? "paused" : "resumed");
        }
        // `/loop`'s contract: a request naming no field is refused, one whose
        // values already hold succeeds with `changed: []`.
        if (typeof data.schedule !== "string" && typeof data.prompt !== "string" && typeof data.paused !== "boolean") {
          return reply({ success: false, error: "Nothing to change." });
        }
        return reply({ success: true, data: { job, changed } });
      }
      if (event === LIVE_RUN) {
        if (job.paused) return reply({ success: false, error: `Loop ${job.id} is paused. Resume it first, then run it.` });
        return reply({ success: true, data: { job, queuedForNextIdle: true } });
      }
      live.delete(job.id);
      return reply({ success: true, data: { removed: job.id } });
    },
  };

  const ctx: any = {
    cwd,
    hasUI: false,
    isProjectTrusted: () => true,
    sessionManager: { getSessionId: () => "session-test" },
    ui: { notify: () => {}, setStatus: () => {} },
  };

  const base: any = {
    events: bus,
    registerTool: (tool: any) => tools.set(tool.name, tool),
    registerCommand: () => {},
    on: (event: string, handler: any) => handlers.set(event, handler),
  };
  // Absorb every other pi surface the extension touches at load; the cases here
  // are about scheduling, not about the UI.
  const pi: any = new Proxy(base, {
    get(target, key) {
      if (key in target) return target[key as keyof typeof target];
      return () => {};
    },
    set: () => true,
  });

  extension(pi);
  await handlers.get("session_start")?.({}, ctx);

  const tool = tools.get("manage_schedules");
  if (!tool) throw new Error("manage_schedules was not registered");

  return {
    tools,
    live,
    cwd,
    call: async (action, params = {}) => {
      const result = await tool.execute("call-1", { action, ...params });
      return result.content[0].text;
    },
    stop: () => {
      handlers.get("session_shutdown")?.({}, ctx);
      rmSync(cwd, { recursive: true, force: true });
    },
  };
}

let open: Harness | undefined;
afterEach(() => {
  open?.stop();
  open = undefined;
});

describe("the one door", () => {
  it("registers manage_schedules and leaves no `schedule` param on Agent", async () => {
    open = await harness();
    const agent = open.tools.get("Agent");
    expect(agent).toBeTruthy();
    const properties = (agent!.parameters as { properties: Record<string, unknown> }).properties;
    expect(properties.schedule).toBeUndefined();
    const schedules = open.tools.get("manage_schedules");
    const action = (schedules!.parameters as { properties: { action: any } }).properties.action;
    expect(action).toBeTruthy();
  });

  it("advertises every verb it accepts, so a caller never has to guess one", async () => {
    open = await harness();
    const schema = open.tools.get("manage_schedules")!.parameters as {
      properties: { action: { description?: string }; backend: { description?: string } };
    };
    // The action list lives in the description because Type.Union renders as an
    // enum: a model reads the enum, but the descriptions are what say what each
    // verb means and which home it acts on.
    expect(JSON.stringify(schema.properties.action)).toMatch(/create/);
    expect(JSON.stringify(schema.properties.action)).toMatch(/cancel/);
    expect(schema.properties.backend.description).toMatch(/cold/);
    expect(schema.properties.backend.description).toMatch(/live/);
  });
});

describe("cold jobs", () => {
  it("creates, lists and cancels a job in the scheduler", async () => {
    open = await harness();
    const created = await open.call("create", { schedule: "25m", prompt: "Still alive." });
    expect(created).toMatch(/^Scheduled cold job \S+: "Still alive\." every 25m/);

    const id = /Scheduled cold job (\S+):/.exec(created)?.[1] as string;
    expect(id).toBeTruthy();

    const listed = await open.call("list");
    expect(listed).toMatch(/\[cold\] every 25m/);
    expect(listed).toMatch(/Still alive\./);

    expect(await open.call("cancel", { id })).toMatch(new RegExp(`Cancelled cold job ${id}`));
    expect(await open.call("list")).toMatch(/Nothing is scheduled in this session\./);
  });

  it("pauses, resumes and re-times a job instead of only being able to delete it", async () => {
    open = await harness();
    const id = /Scheduled cold job (\S+):/.exec(await open.call("create", { schedule: "25m", prompt: "tick" }))?.[1] as string;

    expect(await open.call("pause", { id })).toMatch(/Updated cold job .*paused/);
    expect(await open.call("list")).toMatch(/paused/);

    expect(await open.call("resume", { id })).toMatch(/armed/);
    expect(await open.call("update", { id, schedule: "45m" })).toMatch(/schedule 45m/);
    expect(await open.call("list")).toMatch(/every 45m/);
  });

  it("refuses an empty update, and treats re-asserted values as a no-op rather than an error", async () => {
    open = await harness();
    const id = /Scheduled cold job (\S+):/.exec(await open.call("create", { schedule: "25m", prompt: "tick" }))?.[1] as string;
    expect(await open.call("update", { id })).toMatch(/Nothing to change/);
    // An idempotent caller re-asserts the state it wants; it must be told
    // "already so" without being told it failed, and without a fake change.
    expect(await open.call("update", { id, prompt: "tick", schedule: "25m" })).toMatch(
      /^Cold job \S+ already has those values — nothing changed\./,
    );
  });

  it("refuses to move a job to the other home, and says how to get one there", async () => {
    open = await harness();
    const id = /Scheduled cold job (\S+):/.exec(await open.call("create", { schedule: "25m", prompt: "tick" }))?.[1] as string;
    const text = await open.call("update", { id, backend: "live", schedule: "45m" });
    expect(text).toMatch(/lives in the cold backend/);
    expect(text).toMatch(/nothing was changed/);
    expect(await open.call("list")).toMatch(/every 25m/);
  });

  it("previews a schedule without arming it, and reports what create would refuse", async () => {
    open = await harness();
    const preview = await open.call("preview", { schedule: "0 0 9 * * 1", timezone: "America/Los_Angeles", maxRuns: 2 });
    expect(preview).toMatch(/cron, read in America\/Los_Angeles/);
    expect(preview).toMatch(/nothing was armed/);
    expect(preview.split("\n").filter((line) => /^ {2}\d\./.test(line))).toHaveLength(2);
    expect(await open.call("list")).toMatch(/Nothing is scheduled/);
    expect(await open.call("preview", { schedule: "0 0 9 * * 1", backend: "live" })).toMatch(
      /^create would refuse .*cold backend only/,
    );
  });

  it("fires one now without disarming its schedule", async () => {
    open = await harness();
    const id = /Scheduled cold job (\S+):/.exec(await open.call("create", { schedule: "25m", prompt: "tick" }))?.[1] as string;

    const fired = await open.call("run", { id });

    expect(fired).toMatch(/^Fired cold job /);
    expect(fired).toMatch(/stays armed/);
    // A fire that fails synchronously is reported as one (schedule-run-now.test.ts
    // owns that case, where a manager can be made to throw).
  });

  it("refuses a thinking level a fire could not run, before it is stored", async () => {
    open = await harness();
    const bad = await open.call("create", { schedule: "25m", prompt: "tick", thinking: "turbo" });
    expect(bad).toMatch(/Nothing was scheduled/);
    expect(bad).toMatch(/thinking/);
    expect(await open.call("list")).toMatch(/Nothing is scheduled/);
  });
});

describe("live loops", () => {
  it("creates, lists, re-times and cancels a loop in this session", async () => {
    open = await harness();
    const created = await open.call("create", { backend: "live", schedule: "25m", prompt: "Still alive." });
    expect(created).toMatch(/^Armed live loop live1/);
    expect(created).toMatch(/spends the main context/);

    const listed = await open.call("list");
    expect(listed).toMatch(/\[live\] every 25m/);

    expect(await open.call("update", { id: "live1", schedule: "45m" })).toMatch(/Updated live loop live1/);
    expect(await open.call("cancel", { id: "live1" })).toMatch(/Cancelled live loop live1/);
    expect(open.live.size).toBe(0);
  });

  it("pauses a loop and refuses to run it until it is resumed", async () => {
    open = await harness();
    await open.call("create", { backend: "live", schedule: "25m", prompt: "tick" });

    expect(await open.call("pause", { id: "live1" })).toMatch(/paused/);
    expect(await open.call("run", { id: "live1" })).toMatch(/is paused\. Resume it first/);
    expect(await open.call("resume", { id: "live1" })).toMatch(/resumed/);
    expect(await open.call("run", { id: "live1" })).toMatch(/Queued live loop live1/);
  });

  it("names the id gap instead of guessing when the id belongs to neither home", async () => {
    open = await harness();
    const text = await open.call("cancel", { id: "nope" });
    expect(text).toMatch(/No scheduled job with id "nope"/);
    expect(text).toMatch(/action: "list"/);
  });
});

describe("arguments", () => {
  it("asks for a prompt and a schedule rather than arming half a job", async () => {
    open = await harness();
    expect(await open.call("create", { schedule: "25m" })).toMatch(/`prompt` is required/);
    expect(await open.call("create", { prompt: "Still alive." })).toMatch(/`schedule` is required/);
  });

  it("asks for an id on every verb that needs one", async () => {
    open = await harness();
    for (const action of ["update", "run", "pause", "resume", "cancel"]) {
      expect(await open.call(action, {})).toMatch(/`id` is required/);
    }
  });
});

describe("seeing and stopping everything", () => {
  it("answers `get` with one job instead of the whole roster", async () => {
    open = await harness();
    const id = /Scheduled cold job (\S+):/.exec(
      await open.call("create", { schedule: "25m", prompt: "Still alive." }),
    )?.[1] as string;
    await open.call("create", { schedule: "1h", prompt: "Something else." });

    const got = await open.call("get", { id });

    expect(got).toMatch(new RegExp(id));
    expect(got).toMatch(/Still alive\./);
    // Paying for the roster is the cost `get` exists to avoid.
    expect(got).not.toMatch(/Something else\./);
  });

  it("names a real job when `get` is handed an id that holds nothing", async () => {
    open = await harness();
    await open.call("create", { schedule: "25m", prompt: "Still alive." });

    const got = await open.call("get", { id: "nope" });

    expect(got).toMatch(/"nope"/);
    // An id that names nothing has to answer with the way to find one.
    expect(got).toMatch(/action: "list"/);
  });

  it("pauses every job in one call, across both homes", async () => {
    open = await harness();
    const cold = /Scheduled cold job (\S+):/.exec(
      await open.call("create", { schedule: "25m", prompt: "cold one" }),
    )?.[1] as string;
    await open.call("create", { backend: "live", schedule: "5m", prompt: "live one" });

    const summary = await open.call("pause_all");

    // "Stop everything" is what a caller asks when it does not know what is
    // running, so it cannot require a list first and then N single calls.
    expect(summary).toMatch(/Paused 2 jobs/);
    expect(summary).toMatch(/cold /);
    expect(summary).toMatch(/live live1/);
    expect(await open.call("get", { id: cold })).toMatch(/paused/i);
  });

  it("narrows cancel_all to one home when that is what was meant", async () => {
    open = await harness();
    await open.call("create", { schedule: "25m", prompt: "cold one" });
    await open.call("create", { backend: "live", schedule: "5m", prompt: "live one" });

    const summary = await open.call("cancel_all", { backend: "cold" });

    expect(summary).toMatch(/Cancelled 1 job/);
    expect(summary).not.toMatch(/live live1/);
    expect(await open.call("list")).toMatch(/\[live\]/);
    expect(await open.call("list")).not.toMatch(/cold one/);
  });
});

describe("the two invariants the rewrite has to keep", () => {
  it("requires nothing at the schema level, so one verb's field cannot block another", async () => {
    open = await harness();
    const schema = open.tools.get("manage_schedules")!.parameters as { required?: string[] };

    // `action` is the only schema-level requirement, and it has to stay the only
    // one: TypeBox cannot say "require `schedule` only when action is create", so
    // a schema that demanded any per-verb field would block the verbs that do not
    // take it — `list` has no `id`, the bulk verbs have neither. Each verb checks
    // its own fields at execute time, where the answer reaches the model as text
    // it can act on rather than as a validation failure it never sees.
    expect(schema.required ?? []).toEqual(["action"]);

    const result = await open.tools.get("manage_schedules")!.execute("call-2", {});
    expect(result.content[0].text).toMatch(/action/i);
  });

  it("says a self-paced live loop is awaiting a wakeup instead of inventing a time", async () => {
    open = await harness();
    await open.call("create", { backend: "live", schedule: "5m", prompt: "live one" });
    // Self-paced mode has no cadence to render — the model picks each delay at
    // the end of a turn — so any countdown printed here would be a fiction, and
    // a caller reading one would think the loop was armed when it is waiting.
    open.live.set("live9", { id: "live9", prompt: "paced", mode: "dynamic", runs: 0, paused: false });

    const listed = await open.call("list");

    expect(listed).toMatch(/\[live\].*paced/);
    expect(listed).toMatch(/self-paced/);
    expect(listed).toMatch(/awaiting wakeup/);
  });
});
