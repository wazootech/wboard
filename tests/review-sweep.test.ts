import { describe, expect, test } from "bun:test";
import { orgAllowlist } from "@/github/allowlist.ts";
import { reviewSettingsFor } from "@/github/review-settings.ts";
import type { Fetch } from "@/core/fetch.ts";
import { REVIEWER_HARD_MS } from "@/core/reviewer-limits.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { REVIEWER_MAX_MS } from "@/worker/review-sweep.ts";
import { REVIEW_SWEEP_MAX, REVIEW_SWEEP_MS } from "@/worker/run-windows.ts";
import { PR, world } from "./fixtures/review-world.ts";
import { INSIDE } from "@/backend/our-words.ts";

/** wboardYml answers `<org>/.github/wboard.yml` with this text, and anything else with 404. */
const wboardYml = (text: string, status = 200) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher: Fetch = async (url, init) => {
    calls.push({ url, init });
    return url.endsWith("/acme/.github/contents/wboard.yml")
      ? new Response(text, { status })
      : new Response("", { status: 404 });
  };
  return { calls, fetcher };
};
const SOURCES = "sources:\n  - search: org:acme is:open\n";

describe("the reviewer model must be on the org's allowlist (#150)", () => {
  test("a model the org allows, or any model when it lists none, starts", async () => {
    for (const allow of [[], ["claude-opus-5-6"], [" Claude-Opus-5-6 "]]) {
      const { deps, finish, reviewers } = world({}, { allowedModels: async () => allow });
      finish();
      await syncOrg(deps);
      expect(reviewers()).toMatchObject([{ model: "claude-opus-5-6", state: "running" }]);
    }
  });

  test("a model the org does not allow, or an allowlist that cannot be read, fails the review and pays nothing", async () => {
    const cases: [() => Promise<readonly string[]>, string][] = [
      [async () => ["claude-sonnet-5-5"], "claude-opus-5-6 is not in the org's model allowlist"],
      [() => Promise.reject(new Error("HTTP 502")), `could not read the org's model allowlist: ${INSIDE}`],
      [async () => "claude-fable-5-2" as never, "the org's model allowlist is not a list"],
    ];
    for (const [allowedModels, reason] of cases) {
      const { deps, adapter, finish, reviewers } = world({}, { allowedModels });
      finish();
      await syncOrg(deps);
      expect(reviewers()).toMatchObject([{ state: "failed", reason }]);
      expect(adapter.sessions.size).toBe(1);
    }
  });

  test("the allowlist is read from the org's wboard.yml, with the review token when one is set", async () => {
    const yml = wboardYml(`${SOURCES}models:\n  allow: [claude-fable-5-2]\n`);
    expect(await orgAllowlist("acme", { fetch: yml.fetcher })).toEqual(["claude-fable-5-2"]);
    expect(new Headers(yml.calls[0]?.init.headers).has("authorization")).toBe(false);
    expect(yml.calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
    expect(await orgAllowlist("acme", { fetch: wboardYml(SOURCES).fetcher })).toEqual([]);
    const settings = reviewSettingsFor({ GITHUB_REVIEW_TOKEN: "ro" }, yml.fetcher, "acme");
    expect(await settings?.allowedModels()).toEqual(["claude-fable-5-2"]);
    expect(new Headers(yml.calls[1]?.init.headers).get("authorization")).toBe("bearer ro");
    await expect(orgAllowlist("acme", { fetch: wboardYml("", 404).fetcher })).rejects.toThrow("does not exist");
    await expect(orgAllowlist("acme", { fetch: wboardYml("models: 3").fetcher })).rejects.toThrow();
  });
});

/** failReviewerSpend makes recording the reviewer's opening spend fail, after its paid session started. */
function failReviewerSpend(deps: ReturnType<typeof world>["deps"]) {
  const record = deps.internal.recordSpend;
  deps.internal.recordSpend = (line) =>
    line.session === "fake_2" ? Promise.reject(new Error("spend down")) : record(line);
}

describe("a failed start whose stop also fails stays live (#150)", () => {
  test("the record keeps the session's ID and head, so sync can read or stop it later", async () => {
    const { deps, adapter, finish, reviewers } = world();
    failReviewerSpend(deps);
    adapter.stop = () => Promise.reject(new Error("backend down"));
    finish();
    await syncOrg(deps);
    const [reviewer] = reviewers();
    expect(reviewer).toMatchObject({ state: "running", nativeId: "fake_2", review: { pullRequest: PR, round: 1 } });
    expect(reviewer?.review?.head).toBeString();
  });

  test("when the stop works, the review fails as before", async () => {
    const { deps, adapter, finish, reviewers } = world();
    failReviewerSpend(deps);
    finish();
    await syncOrg(deps);
    expect(reviewers()[0]).toMatchObject({ state: "failed", reason: `the review did not start: ${INSIDE}` });
    expect(adapter.sessions.get("fake_2")!.status.state).toBe("ended");
  });
});

describe("stale reviewers are failed and stopped (#150)", () => {
  async function reviewing() {
    const w = world();
    w.finish();
    await syncOrg(w.deps);
    return { ...w, reviewer: w.reviewers()[0]! };
  }

  test("a reviewer past REVIEWER_MAX_MS is stopped, failed, and its spend closed; one just under is left running", async () => {
    const { deps, store, adapter, spend, reviewer, now } = await reviewing();
    now.at = reviewer.startedAt + REVIEWER_MAX_MS;
    await syncOrg(deps);
    expect(store.get(reviewer.id)?.state).toBe("running");
    now.at += 1;
    await syncOrg(deps);
    expect(store.get(reviewer.id)).toMatchObject({
      state: "failed",
      reason: "the review ran past 30 minutes",
      cause: "timeout",
    });
    expect(adapter.sessions.get(reviewer.nativeId)!.status.state).toBe("ended");
    expect(spend.at(-1)).toMatchObject({ session: reviewer.nativeId, endedAt: now.at });
  });

  test("an expired reviewer's final spend uses the usage read at expiry, not the last sync's (#140)", async () => {
    const { deps, store, adapter, spend, reviewer, now } = await reviewing();
    adapter.sessions.get(reviewer.nativeId)!.usage.cents = 10;
    await syncOrg(deps);
    adapter.sessions.get(reviewer.nativeId)!.usage.cents = 70;
    adapter.status = () => Promise.reject(new Error("backend slow"));
    now.at = reviewer.startedAt + REVIEWER_MAX_MS + 1;
    await syncOrg(deps);
    expect(spend.at(-1)).toMatchObject({ session: reviewer.nativeId, cents: 70, endedAt: now.at });
    expect(store.get(reviewer.id)?.usage?.cents).toBe(70);
  });

  test("a stop that fails is retried each sync, and the reviewer fails at REVIEWER_HARD_MS", async () => {
    const { deps, store, adapter, spend, reviewer, now } = await reviewing();
    const stop = adapter.stop.bind(adapter);
    adapter.stop = () => Promise.reject(new Error("backend down"));
    for (const at of [REVIEWER_MAX_MS + 1, REVIEWER_HARD_MS]) {
      now.at = reviewer.startedAt + at;
      await syncOrg(deps);
      expect(store.get(reviewer.id)?.state).toBe("running");
    }
    now.at = reviewer.startedAt + REVIEWER_HARD_MS + 1;
    await syncOrg(deps);
    expect(store.get(reviewer.id)).toMatchObject({
      state: "failed",
      reason: "the review ran past 60 minutes, and stopping it failed",
    });
    expect(spend.at(-1)).toMatchObject({ session: reviewer.nativeId, endedAt: now.at });
    adapter.stop = stop;
  });

  test("a retried stop that works fails the reviewer then", async () => {
    const { deps, store, adapter, reviewer, now } = await reviewing();
    const stop = adapter.stop.bind(adapter);
    adapter.stop = () => Promise.reject(new Error("backend down"));
    now.at = reviewer.startedAt + REVIEWER_MAX_MS + 1;
    await syncOrg(deps);
    adapter.stop = stop;
    now.at += 60_000;
    await syncOrg(deps);
    expect(store.get(reviewer.id)).toMatchObject({ state: "failed", reason: "the review ran past 30 minutes" });
  });

  test("a reviewer whose session reads 404 is failed at once, though it cannot be stopped", async () => {
    const { deps, store, adapter, reviewer, now } = await reviewing();
    const gone = Object.assign(new Error("not found"), { status: 404 });
    adapter.status = () => Promise.reject(gone);
    adapter.stop = () => Promise.reject(new Error("backend down"));
    await syncOrg(deps);
    expect(store.get(reviewer.id)?.state).toBe("running");
    now.at = reviewer.startedAt + REVIEWER_MAX_MS + 1;
    await syncOrg(deps);
    expect(store.get(reviewer.id)).toMatchObject({
      state: "failed",
      reason: "the review ran too long, and its session was lost",
    });
  });

  test("a reviewer that finishes in its last sync keeps its verdict", async () => {
    const { deps, store, adapter, reviewer, now } = await reviewing();
    adapter.sessions.get(reviewer.nativeId)!.status = {
      state: "idle",
      reason: "end_turn",
      review: { verdict: "iterate", summary: "add a test" },
    };
    now.at = reviewer.startedAt + REVIEWER_MAX_MS + 1;
    await syncOrg(deps);
    expect(store.get(reviewer.id)).toMatchObject({ state: "completed", review: { verdict: "iterate" } });
  });

  test("a stale writer is not a reviewer, so it is left alone", async () => {
    const { deps, store, writer, now } = world();
    now.at += REVIEWER_MAX_MS * 4;
    await syncOrg(deps);
    expect(store.get(writer.id)?.state).toBe("running");
  });
});

describe("missed reviews are swept (#150)", () => {
  /** missed is a writer that completed with a done link while review was off, so no reviewer started. */
  async function missed() {
    const w = world();
    const review = w.deps.review;
    w.deps.review = undefined;
    w.finish();
    await syncOrg(w.deps);
    expect(w.store.get(w.writer.id)).toMatchObject({ state: "completed", done: PR });
    expect(w.reviewers()).toEqual([]);
    w.deps.review = review;
    return w;
  }

  test("the next sync starts the missing review, once, however often it runs", async () => {
    const { deps, adapter, reviewers, store } = await missed();
    expect(store.unreviewed("fake")).toHaveLength(1);
    await syncOrg(deps);
    await Promise.all([syncOrg(deps), syncOrg(deps)]);
    expect(reviewers()).toMatchObject([{ state: "running", review: { pullRequest: PR, round: 1 } }]);
    expect(adapter.sessions.size).toBe(2);
    expect(store.unreviewed("fake")).toEqual([]);
  });

  test("a review that failed is not swept again", async () => {
    const { deps, adapter, reviewers, store } = await missed();
    deps.review = { ...deps.review!, allowedModels: async () => ["none"] };
    await syncOrg(deps);
    await syncOrg(deps);
    expect(reviewers()).toMatchObject([{ state: "failed" }]);
    expect(adapter.sessions.size).toBe(1);
    expect(store.unreviewed("fake")).toEqual([]);
  });

  test("other adapters' writers never crowd out this adapter's, and a busy task waits quietly", async () => {
    const { deps, store, writer, reviewers } = await missed();
    const done = store.get(writer.id)!;
    for (let i = 0; i < REVIEW_SWEEP_MAX + 2; i++)
      store.add({ ...done, id: `other_${i}`, intentKey: `other_${i}`, adapter: "other", task: `acme/app#${100 + i}` });
    expect(store.unreviewed("fake").map((record) => record.id)).toEqual([writer.id]);
    // A live session on the task from another adapter, so this sync leaves it alone.
    store.add({ ...done, id: "busy", intentKey: "busy", adapter: "elsewhere", state: "running", done: undefined });
    const warn = console.warn;
    const warned: unknown[] = [];
    console.warn = (...args: unknown[]) => void warned.push(args);
    try {
      expect(store.unreviewed("fake")).toEqual([]);
      await syncOrg(deps);
    } finally {
      console.warn = warn;
    }
    expect(warned).toEqual([]);
    expect(reviewers()).toEqual([]);
  });

  test("writers older than REVIEW_SWEEP_MS, or with no done link, are left alone", async () => {
    const old = await missed();
    old.now.at += REVIEW_SWEEP_MS + 1;
    await syncOrg(old.deps);
    expect(old.reviewers()).toEqual([]);
    const blocked = world();
    blocked.finish({ state: "idle", reason: "end_turn", report: { kind: "blocked", detail: "needs a key" } });
    await syncOrg(blocked.deps);
    await syncOrg(blocked.deps);
    expect(blocked.store.get(blocked.writer.id)?.done).toBeUndefined();
    expect(blocked.reviewers()).toEqual([]);
  });

  test("the done link is kept once, and never set on a session that has ended", async () => {
    const { store, writer } = world();
    store.update(writer.id, { done: PR });
    store.update(writer.id, { done: "https://github.com/acme/app/pull/10" });
    expect(store.get(writer.id)?.done).toBe(PR);
    const other = world();
    other.store.update(other.writer.id, { move: { state: "failed", endedBy: "adapter", reason: "x" } });
    other.store.update(other.writer.id, { done: PR });
    expect(other.store.get(other.writer.id)?.done).toBeUndefined();
  });
});
