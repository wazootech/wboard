import { describe, expect, test } from "bun:test";
import { readReport } from "@/backend/goal.ts";
import type { DelegationId } from "@/core/delegation/types.ts";
import type { SessionSpend } from "@/core/spend.ts";
import { CLOUD_RUNNER, type CloudDeps, cloudRunner, cloudStart } from "@/hosted/cloud-start.ts";
import type { Session } from "@/hosted/session.ts";
import type { PresenceClient } from "@/presence/client.ts";
import type { PresenceInput } from "@/presence/types.ts";
import { NEVER_STARTED_MS, syncOrg } from "@/worker/cloud-sync.ts";
import type { Internal } from "@/worker/internal.ts";
import { reserveStart } from "@/worker/reserve.ts";
import { SessionStore } from "@/worker/sessions.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { memorySql, SEEDED } from "./fixtures/memory-sql.ts";

const PR = "https://github.com/acme/app/pull/9";

/** world is a cloud backend, a registry, a person's presence, and the leases the Worker renewed or released. */
function world(now = { at: 1_000_000 }) {
  const store = new SessionStore(memorySql(), () => now.at);
  const adapter = new FakeAdapter();
  const leases: string[] = [];
  const spend: SessionSpend[] = [];
  const claims: (PresenceInput | "released")[] = [];
  const internal: Internal = {
    start: async ({ run }) => reserveStart(store, { ...run, delegation: SEEDED }),
    reserve: async (record) => reserveStart(store, { delegation: SEEDED, ...record }),
    delegationSpend: async (id) => store.spendFor(id as DelegationId, 500),
    update: async (id, change) => store.update(id, change),
    live: async () => store.live(),
    get: async (id) => store.get(id),
    forTask: async (task) => store.forTask(task),
    unreviewed: async (adapter) => store.unreviewed(adapter),
    unacted: async (adapter) => store.unacted(adapter),
    lease: async (action, request) => (leases.push(`${action} ${request.task}`), true),
    recordSpend: async (line) => void spend.push(line),
  };
  const presence = {
    put: async (input: PresenceInput) => (claims.push(input), input),
    release: async () => void claims.push("released"),
  } as unknown as PresenceClient;
  const session: Session = { login: "ada", userId: 42, csrf: "c", accessToken: "gh-token", expiresAt: now.at + 1 };
  const models = async () => ({ models: [{ id: "claude-sonnet-5-5", name: "Sonnet" }] });
  const deps: CloudDeps = { session, adapter, internal, presence, models, now: () => now.at };
  return { store, adapter, leases, spend, claims, deps, now };
}

describe("cloud Start", () => {
  test("offers the allowed models as the cloud runner", async () => {
    const { deps } = world();
    expect(await cloudRunner(deps)).toMatchObject({ id: CLOUD_RUNNER, harnesses: ["claude-sonnet-5-5"] });
  });

  test("reserves, claims as the person, starts one capped session, and opens its spend", async () => {
    const { deps, adapter, store, claims, spend } = world();
    await cloudStart(deps, "acme/app#7", "claude-sonnet-5-5");
    await cloudStart(deps, "acme/app#7", "claude-sonnet-5-5");
    expect(adapter.sessions.size).toBe(1);
    const started = adapter.sessions.get("fake_1")!.spec;
    expect(started).toMatchObject({ budgetCents: 500, model: "claude-sonnet-5-5", github: { token: "gh-token" } });
    expect(started.goal).toContain("WBOARD: DONE");
    expect(started.goal).toContain("Your budget is $5.");
    expect(started.goal).toContain("($4) is spent");
    // A later writer must answer the open pull request's review, not stop at green CI (#277).
    expect(started.goal).toContain("fix every BLOCKING finding of its latest review");
    expect(started.goal).toContain("gh pr view <number> --comments");
    expect(store.live()).toMatchObject([{ state: "running", nativeId: "fake_1", payer: "org" }]);
    expect(claims[0]).toMatchObject({ task: "acme/app#7", harness: "claude-managed", activity: "coding" });
    expect(spend).toMatchObject([{ session: "fake_1", cents: 0, capCents: 500 }]);
  });

  test("issues the session a wboard token and puts the payer in the intent", async () => {
    const { deps, adapter, store } = world();
    const issued: string[] = [];
    deps.tools = {
      url: "https://wboard.example/acme/mcp",
      issue: async (record) => (issued.push(record.id), { token: "wbs_x", expiresAt: 1 }),
    };
    await cloudStart(deps, "acme/app#7", "claude-sonnet-5-5", "personal");
    const [record] = store.live();
    expect(issued).toEqual([record!.id]);
    expect(record).toMatchObject({ payer: "personal" });
    expect(record!.intentKey).toContain("|personal|");
    expect(adapter.sessions.get("fake_1")!.spec.tools).toEqual({
      url: "https://wboard.example/acme/mcp",
      token: "wbs_x",
    });
  });

  test("refuses a model the org does not allow, before anything is paid for", async () => {
    const { deps, adapter, store } = world();
    expect(cloudStart(deps, "acme/app#7", "claude-fable-5-2")).rejects.toThrow("not allowed");
    expect(adapter.sessions.size).toBe(0);
    expect(store.live()).toEqual([]);
  });

  test("a backend that fails to start leaves the session failed and the task free", async () => {
    const { deps, adapter, store, claims } = world();
    adapter.start = () => Promise.reject(new Error("quota"));
    expect(cloudStart(deps, "acme/app#7", "claude-sonnet-5-5")).rejects.toThrow("quota");
    await Bun.sleep(0);
    expect(store.live()).toEqual([]);
    expect(claims.at(-1)).toBe("released");
  });
});

describe("cloud sync", () => {
  test("renews a working session's lease and records its spend", async () => {
    const { deps, adapter, leases, spend } = world();
    await cloudStart(deps, "acme/app#7", "claude-sonnet-5-5");
    adapter.sessions.get("fake_1")!.usage.cents = 120;
    expect(await syncOrg(deps)).toBe(1);
    expect(leases).toEqual(["renew acme/app#7"]);
    expect(spend.at(-1)).toMatchObject({ cents: 120 });
    expect(spend.at(-1)).not.toHaveProperty("endedAt");
  });

  test("a done report with a pull request completes the session, releases the task, and stops it", async () => {
    const { deps, adapter, store, leases, spend } = world();
    await cloudStart(deps, "acme/app#7", "claude-sonnet-5-5");
    adapter.sessions.get("fake_1")!.status = {
      state: "idle",
      reason: "end_turn",
      report: { kind: "done", detail: PR },
    };
    await syncOrg(deps);
    expect(store.forTask("acme/app#7")[0]).toMatchObject({ state: "completed", endedBy: "adapter", reason: PR });
    expect(leases).toEqual(["release acme/app#7"]);
    expect(spend.at(-1)?.endedAt).toBeNumber();
    expect(adapter.sessions.get("fake_1")!.status.state).toBe("ended");
  });

  test("a blocked report keeps the session open with its reason", async () => {
    const { deps, adapter, store } = world();
    await cloudStart(deps, "acme/app#7", "claude-sonnet-5-5");
    const report = { kind: "blocked" as const, detail: "needs a secret" };
    adapter.sessions.get("fake_1")!.status = { state: "idle", reason: "end_turn", report };
    await syncOrg(deps);
    expect(store.live()).toMatchObject([{ state: "blocked", reason: "needs a secret" }]);
  });

  test("a reservation that never got its session fails after ten minutes", async () => {
    const { deps, store, leases, now } = world();
    deps.adapter.start = () => new Promise(() => {});
    void cloudStart(deps, "acme/app#7", "claude-sonnet-5-5");
    await Bun.sleep(0);
    now.at += NEVER_STARTED_MS;
    await syncOrg(deps);
    expect(store.forTask("acme/app#7")[0]).toMatchObject({
      state: "failed",
      reason: "the session never started",
      cause: "timeout",
    });
    expect(leases).toEqual(["release acme/app#7"]);
  });
});

describe("session reports", () => {
  test("only the last report line counts, and done needs a pull request link", () => {
    expect(readReport(`work\nWBOARD: BLOCKED first\nmore\nWBOARD: DONE ${PR}`)).toEqual({ kind: "done", detail: PR });
    expect(readReport("WBOARD: DONE all good")).toBeUndefined();
    expect(readReport("WBOARD: BLOCKED")).toEqual({ kind: "blocked", detail: "the session asked for help" });
    expect(readReport("no report here")).toBeUndefined();
  });
});
