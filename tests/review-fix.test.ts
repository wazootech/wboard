import { describe, expect, test } from "bun:test";
import { type CardReview, current } from "@/backend/review-policy/card.ts";
import { buildBoard } from "@/core/board.ts";
import type { Task } from "@/core/task.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { CI_WAIT_MS } from "@/worker/review-act.ts";
import { FIXER_MAX_MS } from "@/worker/review-sweep.ts";
import { HEAD_SHA, MERGE_SHA } from "./fixtures/fake-github.ts";
import { FINDINGS, MERGING, reviewed } from "./fixtures/review-acting.ts";
import { TASK } from "./fixtures/review-world.ts";

const RUNNING = [{ status: "in_progress", conclusion: null }];

/** fixing runs a review to ITERATE and returns the world with its running fixer. */
async function fixing() {
  const r = await reviewed();
  r.say("fake_2", "iterate", "x must be 2");
  await syncOrg(r.deps);
  const fixer = r.fixers()[0]!;
  return { ...r, fixer, native: () => r.adapter.sessions.get(fixer.nativeId)! };
}

describe("a fixer never stays stuck (#158)", () => {
  test("a fixer that reports BLOCKED is failed and stopped, and the card needs you", async () => {
    const r = await fixing();
    r.native().status = { state: "idle", reason: "end_turn", report: { kind: "blocked", detail: "need a decision" } };
    await syncOrg(r.deps);
    expect(r.store.get(r.fixer.id)).toMatchObject({ state: "failed", reason: "the fix is blocked: need a decision" });
    expect(r.native().status.state).toBe("ended");
    expect(r.store.reviews()[TASK]).toMatchObject({ status: "needs-you", reason: expect.stringContaining("blocked") });
    expect(r.store.live()).toEqual([]);
  });

  test("a fixer whose turn ends without a report, or that waits on a person, is failed and stopped", async () => {
    for (const reason of ["end_turn", "requires_action"]) {
      const r = await fixing();
      r.native().status = { state: "idle", reason };
      await syncOrg(r.deps);
      expect(r.store.get(r.fixer.id)).toMatchObject({
        state: "failed",
        reason: `the fix ended without a done report (${reason})`,
      });
      expect(r.native().status.state).toBe("ended");
    }
  });

  test("a fixer stopped at its budget cap says so and names the decision", async () => {
    const r = await fixing();
    r.native().status = { state: "idle", reason: "budget_reached" };
    await syncOrg(r.deps);
    expect(r.store.get(r.fixer.id)).toMatchObject({
      state: "failed",
      reason: "the fix ran out of budget; raise the budget or take over",
      cause: "budget_reached",
    });
  });

  test("a fixer idle before its first turn, with no stop reason, stays live", async () => {
    const r = await fixing();
    r.native().status = { state: "idle" };
    await syncOrg(r.deps);
    expect(r.store.get(r.fixer.id)?.state).toBe("waiting");
    expect(r.store.live().map((s) => s.id)).toContain(r.fixer.id);
    expect(r.native().status.state).toBe("idle");
  });

  test("a fixer past FIXER_MAX_MS is stopped and failed", async () => {
    const r = await fixing();
    r.now.at = r.fixer.startedAt + FIXER_MAX_MS;
    await syncOrg(r.deps);
    expect(r.store.get(r.fixer.id)?.state).toBe("running");
    r.now.at += 1;
    await syncOrg(r.deps);
    expect(r.store.get(r.fixer.id)).toMatchObject({ state: "failed", reason: "the fix ran past 120 minutes" });
    expect(r.native().status.state).toBe("ended");
  });

  test("a claim and release on the task does not orphan a running fixer", async () => {
    const r = await fixing();
    expect(r.store.endForTask(TASK, "release")).toEqual([]);
    expect(r.store.endForTask(TASK, "lease-expiry")).toEqual([]);
    expect(r.store.get(r.fixer.id)?.state).toBe("running");
  });
});

describe("findings that cannot be read (#170)", () => {
  test("the fixer starts with the summary, and a warning names the task and pull request but not the findings", async () => {
    const r = await reviewed();
    r.adapter.findings = () => Promise.reject(new TypeError("archived secret-ish detail"));
    const warned: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void warned.push(args.join(" "));
    try {
      r.say("fake_2", "iterate", "x must be 2");
      await syncOrg(r.deps);
    } finally {
      console.warn = warn;
    }
    const goal = r.adapter.sessions.get(r.fixers()[0]!.nativeId)!.spec.goal;
    expect(goal).toContain("x must be 2");
    expect(goal).not.toContain(FINDINGS);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain(TASK);
    expect(warned[0]).toContain("TypeError");
    expect(warned[0]).not.toContain("x must be 2");
    expect(warned[0]).not.toContain("secret-ish");
  });

  test("a read that finds nothing, without an error, still warns", async () => {
    const r = await reviewed();
    r.adapter.findings = () => Promise.resolve(undefined);
    const warned: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void warned.push(args.join(" "));
    try {
      r.say("fake_2", "iterate", "x must be 2");
      await syncOrg(r.deps);
    } finally {
      console.warn = warn;
    }
    expect(r.adapter.sessions.get(r.fixers()[0]!.nativeId)!.spec.goal).toContain("x must be 2");
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("no findings");
  });

  test("an error name that is not a plain class name is not logged", async () => {
    const r = await reviewed();
    const odd = new Error("m");
    odd.name = "Leaky name: x must be 2";
    r.adapter.findings = () => Promise.reject(odd);
    const warned: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void warned.push(args.join(" "));
    try {
      r.say("fake_2", "iterate", "x must be 2");
      await syncOrg(r.deps);
    } finally {
      console.warn = warn;
    }
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("(error)");
    expect(warned[0]).not.toContain("Leaky");
  });
});

describe("credentials stay apart, per org (#158)", () => {
  test("the Worker reads with the merge token, and the fixer pushes with the fix token only", async () => {
    const r = await fixing();
    const reads = r.gh.calls.filter((call) => call.url.endsWith("/pulls/9") && call.method === "GET");
    expect(reads.at(-1)?.headers.authorization).toBe("bearer merge-token");
    expect(r.native().spec.github).toEqual({ token: "fix-token" });
    expect(r.native().spec.goal).not.toContain("merge-token");
  });

  test("a task outside the credentials' org gets no merge and no fix", async () => {
    const other = { org: "other", mergeToken: "m", mint: async () => ({ token: "f" }) };
    const merge = await reviewed({}, { policy: MERGING, ...other });
    merge.say("fake_2", "merge");
    await syncOrg(merge.deps);
    expect(merge.action()?.reason).toContain("no merge credential for this org");
    expect(merge.merges()).toEqual([]);
    const fix = await reviewed({}, { policy: MERGING, ...other });
    fix.say("fake_2", "iterate", "x must be 2");
    await syncOrg(fix.deps);
    expect(fix.action()?.reason).toContain("no fix credential for this org");
  });
});

describe("waiting only where it helps (#158)", () => {
  test("an ITERATE does not wait for CI", async () => {
    const r = await reviewed({ runs: RUNNING });
    r.say("fake_2", "iterate", "x must be 2");
    await syncOrg(r.deps);
    expect(r.action()?.outcome).toBe("iterate");
  });

  test("a merge waiting on CI reads GitHub once a tick", async () => {
    const r = await reviewed({ runs: RUNNING });
    r.say("fake_2", "merge");
    const before = r.gh.calls.length;
    await syncOrg(r.deps);
    const reads = r.gh.calls.slice(before).filter((call) => call.url.endsWith("/pulls/9"));
    // Once before the files are listed and once after, to see that no push came between.
    expect(reads).toHaveLength(2);
    expect(r.action()).toBeUndefined();
  });

  test("a GitHub failure worth retrying waits, keeps the findings, and goes to a person only past the window", async () => {
    const r = await reviewed({ checksStatus: 503 });
    r.say("fake_2", "iterate", "x must be 2");
    await syncOrg(r.deps);
    expect(r.action()).toBeUndefined();
    r.gh.options.checksStatus = undefined;
    r.now.at += 60_000;
    await syncOrg(r.deps);
    expect(r.action()?.outcome).toBe("iterate");
    expect(r.adapter.sessions.get(r.fixers()[0]!.nativeId)!.spec.goal).toContain(FINDINGS);
    const late = await reviewed({ checksStatus: 429 });
    late.say("fake_2", "merge");
    await syncOrg(late.deps);
    late.now.at += CI_WAIT_MS + 1;
    await syncOrg(late.deps);
    expect(late.action()?.reason).toBe(
      "wboard could not read the pull request: GitHub returned HTTP 429 for /commits/" +
        `${HEAD_SHA}/check-runs?per_page=100`,
    );
  });

  test("a mergeability GitHub has not worked out yet waits, then goes to a person", async () => {
    const r = await reviewed({ pull: { mergeable: null, mergeable_state: "unknown" } });
    r.say("fake_2", "merge");
    await syncOrg(r.deps);
    expect(r.action()).toBeUndefined();
    r.now.at += CI_WAIT_MS + 1;
    await syncOrg(r.deps);
    expect(r.action()?.reason).toBe("the reviewer passed it, but GitHub cannot merge it");
  });
});

describe("a merge whose answer is lost (#158)", () => {
  test("reads the pull request again: merged at the head counts, anything else goes to a person", async () => {
    const r = await reviewed({ mergeStatus: 502, pull: { merged: true, merge_commit_sha: MERGE_SHA } });
    r.say("fake_2", "merge");
    await syncOrg(r.deps);
    expect(r.action()).toMatchObject({ outcome: "merge", mergeSha: MERGE_SHA });
    const lost = await reviewed({ mergeStatus: 502 });
    lost.say("fake_2", "merge");
    await syncOrg(lost.deps);
    expect(lost.action()?.reason).toBe("acting on the review failed: GitHub did not confirm the merge");
    expect(lost.action()?.mergeAttempted).toBe(true);
  });
});

describe("a new commit clears needs-you (#158)", () => {
  const review: CardReview = { pullRequest: "p", round: 1, status: "needs-you", pilot: "ada", head: HEAD_SHA };

  test("a needs-you review on an older head shows as updated", () => {
    const pull = { number: 9, url: "p", state: "open" as const, draft: false, head: "e".repeat(40) };
    expect(current(review, { ...pull, head: HEAD_SHA })).toBe(review);
    expect(current(review)).toBe(review);
    expect(current(review, pull)).toMatchObject({ status: "updated" });
    expect(current({ ...review, status: "merged" }, pull).status).toBe("merged");
    const task = { id: TASK, updatedAt: "", pull } as unknown as Task;
    const cards = buildBoard([task], new Map(), new Map(), new Map([[TASK, review]])).flatMap((c) => c.cards);
    expect(cards[0]?.review?.status).toBe("updated");
  });

  test("another pull request's head does not clear needs-you (#170)", () => {
    const other = { url: "another", head: "e".repeat(40) };
    expect(current(review, other)).toBe(review);
  });

  test("the same pull request's link in another case still clears needs-you (#170)", () => {
    const link = { ...review, pullRequest: "https://github.com/Acme/App/pull/9" };
    const live = { url: "https://github.com/acme/app/pull/9", head: "e".repeat(40) };
    expect(current(link, live)).toMatchObject({ status: "updated" });
  });
});
