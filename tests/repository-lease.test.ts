import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { cloudActions } from "@/hosted/start-actions.ts";
import { createPresenceClient, type PresenceClient } from "@/presence/client.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { ORG_HEADER } from "@/worker/route.ts";
import { createRunTables, readRuns, saveRun } from "@/worker/run-tables.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { session } from "./fixtures/run-world.ts";

const MODEL = "claude-sonnet-5-5";
const HOST = { id: "h1", login: "ada", machine: "box", harnesses: ["claude-code"], runs: ["claude-code"] };
const APP = "acme/app#7";
afterEach(() => mock.restore());

/** world is the board's cloud and host Start over a real PresenceObject and its real leases. */
function world(org: string) {
  spyOn(console, "warn").mockImplementation(() => {});
  // A later minute, well inside the lease, makes the next Start an intent of its own.
  const clock = Date.now;
  let ahead = 0;
  spyOn(Date, "now").mockImplementation(() => clock() + ahead);
  const later = () => void (ahead += 120_000);
  spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    if (path === "/user") return Response.json({ login: "ada", id: 42 });
    return new Response(null, { status: 204 });
  }) as typeof fetch);
  const sql = memorySql();
  const values = new Map<string, unknown>();
  const kv = { get: (k: string) => values.get(k), put: (k: string, v: unknown) => void values.set(k, v) };
  const storage = { sql, transactionSync: sql.transactionSync, kv, setAlarm() {}, deleteAlarm() {} };
  const state = { storage, getWebSockets: () => [] } as unknown as DurableObjectState;
  const object = new PresenceObject(state, { SESSION_SECRET: "ef".repeat(32) });
  const call = (url: string, init?: RequestInit) => {
    const request = new Request(url, init);
    request.headers.set(ORG_HEADER, org);
    return object.fetch(request);
  };
  const real = createPresenceClient("https://presence.internal", "gh", call as typeof fetch);
  const presence: PresenceClient = { ...real, runners: async () => [HOST] };
  const github = { id: "7", name: "acme/app", reads: 0 };
  const adapter = new FakeAdapter();
  /** actionsOf are one person's board actions; every person shares the org, the object and GitHub. */
  const actionsOf = (userId: number) =>
    cloudActions(
      {
        org,
        session: { login: "ada", userId, csrf: "c", accessToken: "gh", expiresAt: Date.now() + 60_000 },
        presence: object,
        fetch: async (url: string | URL | Request) =>
          String(url).includes("/user/memberships/")
            ? Response.json({ role: "member", state: "active" })
            : new Response("sources:\n  - project: 1\n"),
        readFactory: async () => ({ found: false }),
        readRepositoryId: async () => {
          github.reads++;
          return { ok: true, id: github.id, name: github.name, providerCreatedAt: null };
        },
        cloud: { adapter, models: async () => ({ models: [{ id: MODEL, name: "Sonnet" }] }) },
      } as unknown as Parameters<typeof cloudActions>[0],
      presence,
    );
  const actions = actionsOf(42);
  const cloud = (task = APP) => actions.start({ runner: "cloud", task, harness: MODEL });
  const host = (task = APP) => actions.start({ runner: "h1", task, harness: "claude-code" });
  const runs = () => readRuns(sql, "1 = ?", [1]);
  const holders = async () => (await real.list()).map((record) => record.session);
  return { later, sql, github, actions, actionsOf, presence, real, call, cloud, host, runs, holders };
}

describe("a Start never touches another run's lease (#250)", () => {
  test.each(["cloud", "host"] as const)("a %s Start where the name moved leaves the old lease alone", async (how) => {
    const w = world(`lease-moved-${how}`);
    await w.cloud();
    const [old] = w.runs();
    // A preview that reads the same repository knows the run is this repository's; one that reads another does not.
    const same = await w.actions.terms!({ runner: "cloud", task: APP, harness: MODEL });
    expect(same.fix).toContain("the person who started it or an org admin can use Stop on its card");
    expect(same.fix).not.toContain("another repository");
    w.github.id = "8";
    w.later();
    // The host is not connected, so that Start fails after it reserved; its cleanup must still touch only its own.
    await w[how]().catch(() => {});
    expect(w.runs().find((run) => run.id === old!.id)?.state).toBe("running");
    const holders = await w.holders();
    expect(holders).toContain(old!.id);
    expect(holders).toHaveLength(how === "cloud" ? 2 : 1);
  });

  test.each(["cloud", "host"] as const)("a %s Start that loses the claim releases nobody else's", async (how) => {
    const w = world(`lease-lost-${how}`);
    const put = w.presence.put;
    // Another session claims the name between this run's reservation and its own claim.
    w.presence.put = async (input) => {
      await w.real.put({ task: APP, session: "other", harness: "human", activity: "coding" });
      return put(input);
    };
    await expect(w[how]()).rejects.toThrow("already held");
    expect(w.runs().map((run) => run.state)).toEqual(["failed"]);
    expect(await w.holders()).toEqual(["other"]);
  });

  test.each(["cloud", "host"] as const)("a %s Start meets your own claim before reserving anything", async (how) => {
    const w = world(`lease-own-${how}`);
    await w.real.put({ task: APP, session: "box:human", harness: "human", activity: "coding" });
    await expect(w[how]()).rejects.toThrow(`you hold ${APP} from box:human; run \`wboard release ${APP}\``);
    expect(w.runs()).toEqual([]);
    await w.real.release(APP);
    // The world connects no host, so only what happens up to the reservation counts.
    await w[how]().catch(() => {});
    expect(w.runs()).toHaveLength(1);
  });

  test("releasing a run's lease by its ID ends no other run on the name", async () => {
    const w = world("lease-by-id");
    await w.cloud();
    const [first] = w.runs();
    createRunTables(w.sql);
    saveRun(w.sql, session({ id: "ws_other", intentKey: "other", task: APP, state: "running" }), true);
    const body = JSON.stringify({ task: APP, session: first!.id });
    expect(
      await (await w.call("https://presence.internal/internal/leases/release", { method: "POST", body })).json(),
    ).toEqual({ held: true });
    expect(w.runs().find((run) => run.id === "ws_other")?.state).toBe("running");
  });
});

test("a preview reads the repository once, so an earlier name's delegation can be superseded from the page", async () => {
  const w = world("lease-preview");
  await w.cloud();
  const [first] = w.runs();
  await w.real.release(APP);
  w.github.name = "acme/web";
  const ask = { runner: "cloud", task: "acme/web#7", harness: MODEL };
  const before = w.github.reads;
  const offered = await w.actions.terms!(ask);
  expect(offered).toMatchObject({ changed: ["repository"], continues: { delegation: first!.delegation } });
  expect(offered.reason).toContain("an earlier name");
  const terms = await w.actions.terms!({ ...ask, supersedes: first!.delegation });
  expect(terms.ends).toEqual([{ delegation: first!.delegation!, workItem: APP }]);
  expect(w.github.reads).toBe(before + 1);
  await w.actions.start({ ...ask, supersedes: first!.delegation, termsHash: terms.termsHash });
  expect(w.github.reads).toBe(before + 2);
  expect(w.runs().filter((run) => run.task === "acme/web#7")).toHaveLength(1);
});

test("a lease left by the same repository under its earlier name refuses the Start", async () => {
  const w = world("lease-renamed");
  await w.cloud();
  w.sql.exec("UPDATE sessions SET state = 'completed'");
  w.github.name = "acme/web";
  w.later();
  await expect(w.cloud("acme/web#7")).rejects.toThrow("acme/app#7 is held by ada's run");
  expect(w.runs()).toHaveLength(1);
});

test("one person's preview read never serves another's", async () => {
  const w = world("lease-two-people");
  const ask = { runner: "cloud", task: APP, harness: MODEL };
  await w.actions.terms!(ask);
  await w.actionsOf(43).terms!(ask);
  expect(w.github.reads).toBe(2);
});

test("a claim whose run has no repository recorded may be another repository's", async () => {
  const w = world("lease-unrecorded");
  createRunTables(w.sql);
  saveRun(w.sql, session({ id: "ws_bare", intentKey: "bare", task: APP, pilot: "ada", state: "running" }), true);
  await w.real.put({ task: APP, session: "ws_bare", harness: "claude-code", activity: "coding" });
  const offered = await w.actions.terms!({ runner: "cloud", task: APP, harness: MODEL });
  expect(offered.fix).toContain("It may be a run of another repository");
});
