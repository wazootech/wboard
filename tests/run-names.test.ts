import { describe, expect, test } from "bun:test";
import { addressKey, parseAddress } from "@/core/message.ts";
import { createMessageTools } from "@/mcp/message-tools.ts";
import { createMessageClient, type LiveRun } from "@/presence/messages.ts";
import type { RunRecord } from "@/core/run.ts";
import { handleRuns, isRunsPath } from "@/worker/runs-route.ts";
import { RunStore } from "@/worker/runs.ts";
import { handleMessagesApi, isMessagesApi } from "@/worker/messages-api.ts";
import { MessageStore } from "@/worker/messages.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { messageOrg, profileOf } from "./fixtures/message-org.ts";
import { memorySql, SEEDED } from "./fixtures/memory-sql.ts";

const live: LiveRun[] = [
  { id: "ws_1", login: "ada", task: "acme/app#1", harness: "claude" } as LiveRun,
  {
    id: "ws_2",
    login: "bob",
    task: "acme/app#2",
    harness: "claude",
    adapter: "managed-agents",
    kind: "cloud",
    delegation: { id: "dlg_1", status: "granted", spentCents: 120, ceilingCents: 500 },
  } as LiveRun,
  { id: "ws_3", login: "cy", task: "acme/app#3", harness: "codex", legacy: true } as LiveRun,
];

const run = (over: Partial<RunRecord> = {}): RunRecord => ({
  id: "ws_1",
  task: "acme/app#7",
  userId: 42,
  pilot: "ada",
  adapter: "fake",
  kind: "cloud",
  harness: "claude",
  model: "m",
  payer: "org",
  nativeId: "fake_1",
  githubActor: "ada",
  state: "running",
  capabilities: new FakeAdapter().capabilities,
  budgetCents: 500,
  delegation: SEEDED,
  intentKey: "intent-1",
  attempts: [],
  startedAt: 1_000,
  heartbeatAt: 1_000,
  ...over,
});

const api = (token: string) => {
  const store = new MessageStore(memorySql(), () => 1);
  const registry = { held: [], live: [] };
  const people: Record<string, { login: string; userId: number }> = { ok: { login: "ada", userId: 1 } };
  const profiles = {
    of: (who: { login: string }) => profileOf(who.login),
    login: () => undefined,
    account: () => undefined,
    has: () => false,
    name: () => undefined,
  };
  const deps = { identify: async (t: string) => people[t], registry: () => registry, store: () => store, profiles };
  return (path: string) =>
    handleMessagesApi(new Request(`https://p.test${path}`, { headers: { authorization: `Bearer ${token}` } }), deps);
};

describe("the run names", () => {
  test("wboard_runs lists each live run, and the old wboard_sessions is gone", async () => {
    const client = { runs: async () => live } as unknown as ReturnType<typeof createMessageClient>;
    const tools = createMessageTools({ messages: () => client });
    const call = (name: string) => tools.find((tool) => tool.name === name)?.run({}) as Promise<string>;
    const runs = await call("wboard_runs");
    expect(runs).toStartWith("run:ws_1 ada");
    expect(runs).toContain("under dlg_1");
    expect(runs).toContain("pre-delegation");
    expect(tools.map((tool) => tool.name)).not.toContain("wboard_sessions");
  });

  test("/v1/runs answers a member and refuses an unknown token, and /v1/sessions is gone", async () => {
    expect((await api("ok")("/v1/runs")).status).toBe(200);
    expect((await api("nope")("/v1/runs")).status).toBe(401);
    expect([isMessagesApi("/v1/runs"), isMessagesApi("/v1/sessions")]).toEqual([true, false]);
  });

  test("/v1/runs lists a live run", async () => {
    const org = messageOrg();
    const call = (path: string) =>
      handleMessagesApi(new Request(`https://p.test${path}`, { headers: { authorization: "bearer t-ada" } }), {
        identify: async () => ({ login: "ada", userId: 1 }),
        registry: () => org.registry,
        store: () => org.store,
        profiles: {
          of: (who) => profileOf(who.login),
          login: () => undefined,
          account: () => undefined,
          has: () => false,
          name: () => undefined,
        },
      });
    expect(((await (await call("/v1/runs")).json()) as unknown[]).length).toBeGreaterThan(0);
  });

  test("the internal route reserves a run once, reads it and moves it", async () => {
    const store = new RunStore(memorySql());
    const at = (prefix: string, path: string, init?: RequestInit) =>
      handleRuns(new Request(`https://presence.internal${prefix}${path}`, init), store);
    const reserved = await at("/internal/runs/", "reserve", { method: "POST", body: JSON.stringify(run()) });
    expect(reserved.status).toBe(201);
    expect(((await (await at("/internal/runs/", "ws_1")).json()) as RunRecord).task).toBe("acme/app#7");
    const moved = await at("/internal/runs/", "ws_1", {
      method: "PATCH",
      body: JSON.stringify({ move: { state: "waiting" } }),
    });
    expect(((await moved.json()) as RunRecord).state).toBe("waiting");
    const again = await at("/internal/runs/", "reserve", { method: "POST", body: JSON.stringify(run()) });
    expect(again.status).toBe(200);
  });

  test("a stored message to session:<id> still reaches its recipient, including one sent to run:<id>", async () => {
    const org = messageOrg();
    const viaOld = await org.send("t-ada", { kind: "session", id: "ws_2" }, "old");
    const viaNew = await org.send("t-ada", parseAddress("run:ws_2")!, "new");
    expect(Object.keys(await org.tokenBodies("ws_2"))).toEqual(expect.arrayContaining([viaOld, viaNew]));
    expect((await org.store.get(viaNew))?.to.kind).toBe("session");
  });

  test("only the runs prefix reaches the runs route", () => {
    expect(isRunsPath("/internal/runs/ws_1")).toBe(true);
    expect(isRunsPath("/internal/sessions/ws_1")).toBe(false);
    expect(isRunsPath("/internal/spend/")).toBe(false);
  });

  test("run:<id> and session:<id> parse to one address", () => {
    expect(parseAddress("run:ws_1")).toEqual(parseAddress("session:ws_1"));
    expect(addressKey(parseAddress("run:ws_1") ?? { kind: "task", id: "x" })).toBe("session:ws_1");
  });

  test("the client asks /v1/runs only", async () => {
    const seen: string[] = [];
    const dead = async (url: string) => (seen.push(new URL(url).pathname), Response.json({}, { status: 404 }));
    await expect(createMessageClient("https://p.test", "t", "s", dead).runs()).rejects.toThrow("404");
    expect(seen).toEqual(["/v1/runs"]);
  });
});
