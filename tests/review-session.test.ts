import { describe, expect, test } from "bun:test";
import type { NativeStatus } from "@/backend/contract.ts";
import { DIFF_MAX } from "@/backend/review-policy/material.ts";
import { pullIn } from "@/backend/review-policy/pull.ts";
import { DEFAULT_REVIEW_POLICY } from "@/backend/review-policy/policy.ts";
import {
  MIN_REVIEW_CENTS,
  type ReviewSettings,
  reviewSettingsFor,
  startReview,
} from "@/backend/review-policy/reviewer.ts";
import { newRecord } from "@/backend/records.ts";
import type { SessionRecord } from "@/core/session.ts";
import type { SessionSpend } from "@/core/spend.ts";
import type { Fetch } from "@/github/client.ts";
import { type SyncDeps, syncOrg } from "@/worker/cloud-sync.ts";
import { type HubHost, PresenceHub } from "@/worker/hub.ts";
import type { Internal } from "@/worker/internal.ts";
import { reserveStart } from "@/worker/reserve.ts";
import { SessionStore } from "@/worker/sessions.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { DIFF, fakeGitHub, HEAD_SHA } from "./fixtures/fake-github.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const TASK = "acme/app#7";
const PR = "https://github.com/acme/app/pull/9";
/** world is a registry with one writer session on TASK, a fake backend, and review on with the default policy. */
function world(writer: Partial<SessionRecord> = {}, settings: Partial<ReviewSettings> = {}) {
  const now = { at: 1_000_000 };
  const store = new SessionStore(memorySql(), () => now.at);
  const adapter = new FakeAdapter();
  const spend: SessionSpend[] = [];
  const internal: Internal = {
    reserve: async (record) => reserveStart(store, record),
    update: async (id, change) => store.update(id, change),
    live: async () => store.live(),
    lease: async () => true,
    recordSpend: async (line) => void spend.push(line),
  };
  const github = fakeGitHub();
  const review: ReviewSettings = { policy: DEFAULT_REVIEW_POLICY, payer: "org", fetch: github.fetcher, ...settings };
  const deps: SyncDeps = { adapter, internal, now: () => now.at, review };
  const pilot = { userId: 42, login: "ada" };
  const base = newRecord({ pilot, task: TASK, model: "claude-sonnet-5-5", payer: "org" }, adapter, now.at);
  const record = { ...base, nativeId: "w_1", state: "running" as const, ...writer };
  store.add(record);
  adapter.sessions.set("w_1", {
    spec: { task: TASK, goal: "write", model: record.model, budgetCents: 500, idempotencyKey: record.intentKey },
    status: { state: "running" },
    inbox: [],
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, activeSeconds: 0, cents: 120 },
  });
  const finish = (status: NativeStatus = { state: "idle", reason: "end_turn", report: { kind: "done", detail: PR } }) =>
    void (adapter.sessions.get("w_1")!.status = status);
  const reviewers = () => store.forTask(TASK).filter((session) => session.review);
  return { store, adapter, spend, deps, github, finish, reviewers, writer: record };
}

describe("starting a reviewer", () => {
  test("a done report starts one reviewer on the paired model, the writer's payer and the rest of its budget", async () => {
    const { deps, adapter, spend, github, finish, reviewers, writer } = world();
    finish();
    await syncOrg(deps);
    const [reviewer] = reviewers();
    expect(reviewer).toMatchObject({
      model: "claude-fable-5-2",
      payer: "org",
      budgetCents: 380,
      state: "running",
      review: { pullRequest: PR, round: 1, writer: writer.id, head: HEAD_SHA, truncated: false },
    });
    const spec = adapter.sessions.get(reviewer!.nativeId)!.spec;
    expect(spec).toMatchObject({
      model: "claude-fable-5-2",
      budgetCents: 380,
      idempotencyKey: "review|acme/app/pull/9|1",
    });
    expect(spec.github).toBeUndefined();
    expect(spec.tools).toBeUndefined();
    expect(spec.goal).toContain("WBOARD: REVIEW MERGE");
    expect(spec.goal).toContain('title: "Make x"');
    expect(spec.goal).toContain(HEAD_SHA);
    expect(spec.goal).toContain(DIFF);
    expect(github.calls.map((call) => call.method)).toEqual(["GET", "GET", "GET"]);
    expect(github.calls.every((call) => call.timed)).toBe(true);
    expect(github.calls.some((call) => "authorization" in call.headers)).toBe(false);
    expect(spend.at(-1)).toMatchObject({ session: reviewer!.nativeId, capCents: 380, model: "claude-fable-5-2" });
  });

  test("repeated and racing syncs start one reviewer per pull request and round", async () => {
    const { deps, adapter, finish, reviewers } = world();
    finish();
    await Promise.all([syncOrg(deps), syncOrg(deps)]);
    await syncOrg(deps);
    expect(reviewers()).toHaveLength(1);
    expect(adapter.sessions.size).toBe(2);
  });

  test("a read-only token is sent to GitHub when one is set", async () => {
    const { deps, github, finish } = world({}, { token: "ro-token" });
    finish();
    await syncOrg(deps);
    expect(github.calls.every((call) => call.headers.authorization === "bearer ro-token")).toBe(true);
  });

  test("a writer billed to a payer the adapter does not bill gets a failed reviewer, and nothing is paid", async () => {
    const { deps, adapter, finish, reviewers } = world({ payer: "personal" });
    finish();
    await syncOrg(deps);
    expect(reviewers()).toMatchObject([
      { payer: "personal", state: "failed", reason: "reviews cannot bill your own key yet" },
    ]);
    expect(adapter.sessions.size).toBe(1);
  });

  test("the reviewer bills the writer's payer when the adapter bills it", async () => {
    const { deps, finish, reviewers } = world({ payer: "personal" }, { payer: "personal" });
    finish();
    await syncOrg(deps);
    expect(reviewers()).toMatchObject([{ payer: "personal", state: "running" }]);
  });

  test("too little budget, a pull request elsewhere, or a GitHub error leaves the review failed", async () => {
    const cases: [Partial<SessionRecord>, Partial<ReviewSettings>, string, string][] = [
      [{ budgetCents: 120 + MIN_REVIEW_CENTS - 1 }, {}, PR, "too little budget is left to review"],
      [{}, {}, "https://github.com/evil/app/pull/9", "the pull request is not in the task's repository"],
      [{}, { fetch: fakeGitHub({ status: 404 }).fetcher }, PR, "the review did not start: GitHub returned HTTP 404"],
      [{ model: "gpt-9" }, {}, PR, "no reviewer model pairs with gpt-9"],
      [
        {},
        { fetch: fakeGitHub({ pull: { state: "closed" } }).fetcher },
        PR,
        "the review did not start: the pull request is not open",
      ],
    ];
    for (const [writer, settings, pr, reason] of cases) {
      const { deps, adapter, finish, reviewers } = world(writer, settings);
      finish({ state: "idle", reason: "end_turn", report: { kind: "done", detail: pr } });
      await syncOrg(deps);
      expect(reviewers()[0]?.state).toBe("failed");
      expect(reviewers()[0]?.reason).toStartWith(reason);
      expect(adapter.sessions.size).toBe(1);
    }
  });

  test("a long diff is cut, and the reviewer is told to ask a person about what it cannot see", async () => {
    const { deps, adapter, finish, reviewers } = world(
      {},
      { fetch: fakeGitHub({ diff: "+".repeat(DIFF_MAX + 10) }).fetcher },
    );
    finish();
    await syncOrg(deps);
    const goal = adapter.sessions.get(reviewers()[0]!.nativeId)!.spec.goal;
    expect(goal).toContain(`cut at ${DIFF_MAX} characters`);
    expect(reviewers()[0]?.review?.truncated).toBe(true);
    expect(goal).not.toContain("+".repeat(DIFF_MAX + 1));
  });
});

describe("paid sessions never run unrecorded", () => {
  test("a writer whose cost is unknown gets no reviewer, so the reviewer's cap is never a guess", async () => {
    const { deps, adapter, finish, reviewers } = world();
    delete adapter.sessions.get("w_1")!.usage.cents;
    finish();
    await syncOrg(deps);
    expect(reviewers()).toMatchObject([{ state: "failed", reason: "writer cost unknown" }]);
    expect(adapter.sessions.size).toBe(1);
  });

  test("a failure after the paid start stops that session", async () => {
    const { deps, adapter, finish, reviewers } = world();
    const update = deps.internal.update;
    deps.internal.update = (id, change) =>
      change.nativeId ? Promise.reject(new Error("registry down")) : update(id, change);
    finish();
    await syncOrg(deps);
    expect(reviewers()[0]).toMatchObject({ state: "failed", reason: "the review did not start: registry down" });
    expect(adapter.sessions.get("fake_2")!.status.state).toBe("ended");
  });

  test("spellings of one pull request link share one review", async () => {
    const { deps, store, adapter, finish, reviewers, writer } = world();
    finish();
    await syncOrg(deps);
    await startReview(deps, store.get(writer.id)!, "https://github.com/ACME/App/pull/9");
    expect(reviewers()).toHaveLength(1);
    expect(adapter.sessions.size).toBe(2);
  });

  test("releasing the task leaves a live reviewer to finish, be stopped, and have its spend closed", async () => {
    const { deps, store, adapter, spend, finish, reviewers } = world();
    finish();
    await syncOrg(deps);
    const reviewer = reviewers()[0]!;
    // The person who held the task releases it through the presence API, as the board's Release does.
    const host: HubHost = {
      sockets: () => [],
      accept: () => {
        throw new Error("no sockets here");
      },
      load: () => [],
      save: () => {},
      wakeAt: () => {},
      ended: (task, by) => void store.endForTask(task, by),
    };
    const hub = new PresenceHub(host, async () => "ada");
    const lease = (method: string, body?: string) =>
      hub.fetch(
        new Request("https://p.test/v1/presence/acme/app/7", { method, body, headers: { authorization: "bearer t" } }),
      );
    expect((await lease("PUT", JSON.stringify({ session: "s1", harness: "codex", note: "x" }))).status).toBe(200);
    expect((await lease("DELETE")).status).toBe(204);
    expect(store.get(reviewer.id)?.state).toBe("running");
    adapter.sessions.get(reviewer.nativeId)!.status = {
      state: "idle",
      reason: "end_turn",
      review: { verdict: "human", summary: "touches auth" },
    };
    await syncOrg(deps);
    expect(store.get(reviewer.id)).toMatchObject({ state: "completed", review: { verdict: "human" } });
    expect(adapter.sessions.get(reviewer.nativeId)!.status.state).toBe("ended");
    expect(spend.at(-1)).toMatchObject({ session: reviewer.nativeId, endedAt: expect.any(Number) });
  });
});

describe("review switched off", () => {
  test("without review settings, or with another mechanism, no reviewer starts", async () => {
    for (const review of [undefined, { ...DEFAULT_REVIEW_POLICY, mechanism: "custom" as const }]) {
      const { deps, adapter, finish, reviewers } = world();
      if (review) deps.review = { ...deps.review!, policy: review };
      else deps.review = undefined;
      finish();
      await syncOrg(deps);
      expect(reviewers()).toEqual([]);
      expect(adapter.sessions.size).toBe(1);
    }
  });

  test("WBOARD_REVIEW=off switches review off; otherwise it is on with the default policy", () => {
    const fetcher: Fetch = async () => new Response();
    expect(reviewSettingsFor({ WBOARD_REVIEW: "Off" }, fetcher)).toBeUndefined();
    expect(reviewSettingsFor({}, fetcher)).toMatchObject({ policy: DEFAULT_REVIEW_POLICY, payer: "org" });
    expect(reviewSettingsFor({ GITHUB_REVIEW_TOKEN: " t " }, fetcher)?.token).toBe("t");
  });

  test("a blocked report starts no reviewer", async () => {
    const { deps, finish, reviewers } = world();
    finish({ state: "idle", reason: "end_turn", report: { kind: "blocked", detail: "needs a secret" } });
    await syncOrg(deps);
    expect(reviewers()).toEqual([]);
  });
});

describe("capturing the verdict", () => {
  async function reviewing() {
    const w = world();
    w.finish();
    await syncOrg(w.deps);
    const reviewer = w.reviewers()[0]!;
    const set = (status: NativeStatus) => void (w.adapter.sessions.get(reviewer.nativeId)!.status = status);
    return { ...w, reviewer, set };
  }

  test("the verdict and its summary are stored on the reviewer, which completes and is stopped", async () => {
    const { deps, store, adapter, reviewer, set } = await reviewing();
    set({ state: "idle", reason: "end_turn", review: { verdict: "iterate", summary: "add a test for x" } });
    await syncOrg(deps);
    expect(store.get(reviewer.id)).toMatchObject({
      state: "completed",
      reason: "iterate: add a test for x",
      review: { pullRequest: PR, round: 1, verdict: "iterate", summary: "add a test for x" },
    });
    expect(adapter.sessions.get(reviewer.nativeId)!.status.state).toBe("ended");
    expect(adapter.sessions.get("w_1")!.inbox).toEqual([]);
  });

  test("a reviewer still at work is left running; one that ends without a verdict fails", async () => {
    const { deps, store, reviewer, set } = await reviewing();
    set({ state: "idle" });
    await syncOrg(deps);
    expect(store.get(reviewer.id)).toMatchObject({ state: "waiting" });
    set({ state: "idle", reason: "end_turn" });
    await syncOrg(deps);
    expect(store.get(reviewer.id)).toMatchObject({
      state: "failed",
      reason: "the review ended without a verdict line",
    });
    expect(store.get(reviewer.id)?.review?.verdict).toBeUndefined();
  });

  test("a reviewer that runs out of budget fails with the reason", async () => {
    const { deps, store, reviewer, set } = await reviewing();
    set({ state: "idle", reason: "budget_reached" });
    await syncOrg(deps);
    expect(store.get(reviewer.id)).toMatchObject({ state: "failed", reason: "the review stopped: budget_reached" });
  });
});

describe("pull request links", () => {
  test("only a pull request in the task's own repository counts", () => {
    expect(pullIn(TASK, PR)).toBe(9);
    expect(pullIn(TASK, "https://github.com/Acme/App/pull/9")).toBe(9);
    expect(pullIn(TASK, "https://github.com/acme/other/pull/9")).toBeUndefined();
    expect(pullIn(TASK, "https://github.com/acme/app/issues/9")).toBeUndefined();
  });
});
