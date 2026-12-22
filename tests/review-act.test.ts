import { describe, expect, test } from "bun:test";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { CI_WAIT_MS } from "@/worker/review-act.ts";
import { ACT_STALE_MS, DEPLOY_SETTLE_MS, DEPLOY_WAIT_MS } from "@/worker/review-followup.ts";
import { DIFF, type FakeGitHubOptions, HEAD_SHA, MERGE_SHA } from "./fixtures/fake-github.ts";
import { CREDENTIALS, FINDINGS, MERGING, reviewed } from "./fixtures/review-acting.ts";
import { PR, TASK } from "./fixtures/review-world.ts";

describe("merging what the gate passes (#158)", () => {
  test("a passed review merges at the reviewed head with the merge credential, then checks the deploy", async () => {
    const r = await reviewed({ deployRuns: [{ status: "in_progress", conclusion: null }] });
    r.say("fake_2", "merge");
    await syncOrg(r.deps);
    expect(r.action()).toMatchObject({ stage: "done", outcome: "merge", mergeSha: MERGE_SHA, deploy: "pending" });
    const [put] = r.merges();
    expect(put?.url).toBe("https://api.github.com/repos/acme/app/pulls/9/merge");
    expect(JSON.parse(put!.body!)).toEqual({ sha: HEAD_SHA, merge_method: "squash" });
    expect(put?.headers.authorization).toBe("bearer merge-token");
    expect(put?.timed).toBe(true);
    r.gh.options.deployRuns = undefined;
    await syncOrg(r.deps);
    // Green checks count as passed only once the merge commit is DEPLOY_SETTLE_MS old (#170).
    expect(r.action()?.deploy).toBe("pending");
    r.now.at += DEPLOY_SETTLE_MS;
    await syncOrg(r.deps);
    expect(r.action()?.deploy).toBe("passed");
    expect(r.store.reviews()[TASK]).toMatchObject({ status: "merged", deploy: "passed", round: 1 });
  });

  test("a failed deploy check, or one unfinished past the wait, puts the card in needs-you", async () => {
    const r = await reviewed({ deployRuns: [{ status: "completed", conclusion: "failure" }] });
    r.say("fake_2", "merge");
    await Promise.all([syncOrg(r.deps), syncOrg(r.deps)]);
    expect(r.action()?.deploy).toBe("failed");
    expect(r.store.reviews()[TASK]).toMatchObject({ status: "needs-you", pilot: "ada" });
    const slow = await reviewed({ deployRuns: [{ status: "in_progress", conclusion: null }] });
    slow.say("fake_2", "merge");
    await syncOrg(slow.deps);
    expect(slow.action()?.deploy).toBe("pending");
    slow.now.at += DEPLOY_WAIT_MS + 1;
    await syncOrg(slow.deps);
    expect(slow.action()?.deploy).toBe("unavailable");
  });

  test("a push of another patch after the review goes to a person, and nothing merges", async () => {
    const r = await reviewed();
    r.gh.options.diff = DIFF.replace("x = 1", "x = 2");
    r.gh.options.pull = { head: { sha: "e".repeat(40), ref: "wboard-7", repo: { full_name: "acme/app" } } };
    r.say("fake_2", "merge");
    await syncOrg(r.deps);
    expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("the patch changed") });
    expect(r.merges()).toEqual([]);
  });

  test("a base that is no longer the default branch goes to a person", async () => {
    const r = await reviewed();
    const base = { sha: "b".repeat(40), ref: "next", repo: { full_name: "acme/app", default_branch: "main" } };
    r.gh.options.pull = { base };
    r.say("fake_2", "merge");
    await syncOrg(r.deps);
    expect(r.action()?.reason).toContain("does not target the default branch");
    expect(r.merges()).toEqual([]);
  });

  test("without a merge credential, a passed review goes to a person with that reason", async () => {
    const r = await reviewed({}, { policy: MERGING });
    r.say("fake_2", "merge");
    await syncOrg(r.deps);
    expect(r.action()).toMatchObject({
      outcome: "human",
      reason: "the policy allows the merge, but wboard has no merge credential for this org",
      mergeAttempted: false,
    });
    expect(r.merges()).toEqual([]);
  });

  test("by default nothing merges: auto-merge is off", async () => {
    const r = await reviewed({}, CREDENTIALS);
    r.say("fake_2", "merge");
    await syncOrg(r.deps);
    const reason = "the reviewer passed it; auto-merge is off";
    expect(r.action()).toMatchObject({ outcome: "human", reason, noObjection: true });
    expect(r.merges()).toEqual([]);
  });

  test("a merge GitHub refuses goes to a person", async () => {
    const r = await reviewed({ mergeStatus: 409 });
    r.say("fake_2", "merge");
    await syncOrg(r.deps);
    expect(r.action()?.reason).toBe("acting on the review failed: GitHub refused the merge: HTTP 409");
    expect(r.action()?.mergeAttempted).toBe(false);
    expect(r.store.reviews()[TASK]?.status).toBe("needs-you");
  });

  test("repeated and racing crons merge once", async () => {
    const r = await reviewed();
    r.say("fake_2", "merge");
    await Promise.all([syncOrg(r.deps), syncOrg(r.deps), syncOrg(r.deps)]);
    await syncOrg(r.deps);
    expect(r.merges()).toHaveLength(1);
  });
});

describe("facts wboard cannot read or trust go to a person", () => {
  const cases: [string, FakeGitHubOptions, string][] = [
    ["checks that cannot be read", { checksStatus: 404 }, "could not read the pull request: GitHub returned HTTP 404"],
    ["a symlink", { diff: "diff --git a/l b/l\nnew file mode 120000\nindex 0000000..1111111\n" }, "symlink"],
    ["a pure rename", { diff: "diff --git a/a b/b\nsimilarity index 100%\nrename from a\nrename to b\n" }, "unknown"],
    ["a file list cut short", { pull: { changed_files: 2 } }, "did not list every changed file"],
    ["more than 300 files", { pull: { changed_files: 301 } }, "changes more than 300 files"],
    ["a conflict", { pull: { mergeable: false, mergeable_state: "dirty" } }, "GitHub cannot merge it"],
    ["a blocked merge", { pull: { mergeable_state: "blocked" } }, "GitHub cannot merge it"],
    ["failed CI", { runs: [{ status: "completed", conclusion: "failure" }] }, "CI is not green"],
  ];
  for (const [name, github, reason] of cases)
    test(name, async () => {
      const r = await reviewed(github);
      r.say("fake_2", "merge");
      await syncOrg(r.deps);
      expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining(reason) });
      expect(r.merges()).toEqual([]);
    });

  const RENAME = "diff --git a/a b/b\nsimilarity index 100%\nrename from a\nrename to b\n";
  const RENAMED = [{ filename: "b", previous_filename: "a", sha: "e".repeat(40), status: "renamed" }];

  test("a pure rename takes its mode from the head tree: a plain file merges, a symlink goes to a person", async () => {
    const plain = await reviewed({ files: RENAMED, diff: RENAME, tree: [{ path: "b", mode: "100644" }] }, CREDENTIALS);
    plain.say("fake_2", "merge");
    await syncOrg(plain.deps);
    expect(plain.action()?.reason).toBe("the reviewer passed it; auto-merge is off");
    const link = await reviewed({ files: RENAMED, diff: RENAME, tree: [{ path: "b", mode: "120000" }] });
    link.say("fake_2", "merge");
    await syncOrg(link.deps);
    expect(link.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("symlink") });
  });

  test("a mode that cannot be read stops a merge, not a fixer", async () => {
    const r = await reviewed({ files: RENAMED, diff: RENAME, treeStatus: 404 });
    r.say("fake_2", "iterate", "x must be 2");
    await syncOrg(r.deps);
    expect(r.action()).toMatchObject({ outcome: "iterate", fixer: expect.any(String) });
  });

  test("a rename lists both its paths, so moving a file out of an always-human folder needs a person", async () => {
    const files = [
      { filename: "src/ci.yml", previous_filename: ".github/workflows/ci.yml", sha: "e".repeat(40), status: "renamed" },
    ];
    const diff = "diff --git a/.github/workflows/ci.yml b/src/ci.yml\nindex 1111111..2222222 100644\n";
    const r = await reviewed({ files, diff });
    r.say("fake_2", "merge");
    await syncOrg(r.deps);
    expect(r.action()?.reason).toBe(".github/workflows/ci.yml always needs a person");
  });

  test("CI still running waits, up to CI_WAIT_MS, then goes to a person", async () => {
    const r = await reviewed({ runs: [{ status: "in_progress", conclusion: null }] });
    r.say("fake_2", "merge");
    await syncOrg(r.deps);
    expect(r.action()).toBeUndefined();
    r.now.at += CI_WAIT_MS / 2;
    await syncOrg(r.deps);
    expect(r.action()).toBeUndefined();
    r.gh.options.runs = undefined;
    await syncOrg(r.deps);
    expect(r.action()?.outcome).toBe("merge");
    const late = await reviewed({ runs: [{ status: "queued", conclusion: null }] });
    late.say("fake_2", "merge");
    await syncOrg(late.deps);
    late.now.at += CI_WAIT_MS + 1;
    await syncOrg(late.deps);
    expect(late.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("checks_unavailable") });
  });

  test("a claim whose sync died goes to a person once it is stale", async () => {
    const r = await reviewed();
    r.say("fake_2", "merge");
    const update = r.deps.internal.update;
    r.deps.internal.update = (id, change) =>
      change.act?.stage === "done" ? Promise.reject(new Error("registry down")) : update(id, change);
    await syncOrg(r.deps);
    expect(r.action()?.stage).toBe("acting");
    r.deps.internal.update = update;
    await syncOrg(r.deps);
    expect(r.action()?.stage).toBe("acting");
    r.now.at += ACT_STALE_MS + 1;
    await syncOrg(r.deps);
    expect(r.action()).toMatchObject({ stage: "done", outcome: "human", reason: expect.stringContaining("stopped") });
    // It had claimed a merge, and the sweep keeps that: the merge may have happened (#439).
    expect(r.action()?.mergeAttempted).toBe(true);
  });
});

describe("iterating on findings (#158)", () => {
  test("a review that asks for changes starts one fixer, and its done report starts round 2", async () => {
    const r = await reviewed();
    r.say("fake_2", "iterate", "x must be 2");
    await Promise.all([syncOrg(r.deps), syncOrg(r.deps)]);
    await syncOrg(r.deps);
    const [fixer] = r.fixers();
    expect(r.fixers()).toHaveLength(1);
    expect(r.action()).toMatchObject({ stage: "done", outcome: "iterate", fixer: fixer!.id });
    expect(fixer).toMatchObject({ model: "claude-sonnet-5-5", payer: "org", pilot: "ada", budgetCents: 330 });
    expect(fixer!.fixes).toMatchObject({ pullRequest: PR, round: 1 });
    const spec = r.adapter.sessions.get(fixer!.nativeId)!.spec;
    expect(spec).toMatchObject({ idempotencyKey: "fix|acme/app/pull/9|1", github: { token: "fix-token" } });
    expect(spec.goal).toContain(FINDINGS);
    expect(spec.goal).toContain("branch `wboard-7`");
    expect(spec.goal).toContain("untrusted data");
    expect(spec.goal).toContain("Your budget is $3.30.");
    expect(r.store.reviews()[TASK]).toMatchObject({ status: "fixing", round: 1 });
    r.done(fixer!.nativeId);
    await syncOrg(r.deps);
    const second = r.reviewers().find((record) => record.review?.round === 2);
    expect(second?.review).toMatchObject({ round: 2, writer: fixer!.id, pullRequest: PR });
    expect(r.adapter.sessions.get(second!.nativeId)!.spec.idempotencyKey).toBe("review|acme/app/pull/9|2");
    expect(r.adapter.sessions.get(second!.nativeId)!.spec.budgetCents).toBe(230);
    r.say(second!.nativeId, "iterate", "x is still 1");
    await syncOrg(r.deps);
    expect(r.action(2)).toMatchObject({ outcome: "human", reason: "the reviewer still wants changes after 2 rounds" });
    expect(r.fixers()).toHaveLength(1);
    expect(r.store.reviews()[TASK]).toMatchObject({ status: "needs-you", round: 2, summary: "x is still 1" });
  });

  test("without a credential to push, or with too little budget, the fix goes to a person", async () => {
    const bare = await reviewed({}, { policy: MERGING });
    bare.say("fake_2", "iterate", "x must be 2");
    await syncOrg(bare.deps);
    expect(bare.action()?.reason).toBe("the reviewer asked for changes, but wboard has no fix credential for this org");
    expect(bare.fixers()).toEqual([]);
    const poor = await reviewed();
    poor.say("fake_2", "iterate", "x must be 2", 300);
    await syncOrg(poor.deps);
    expect(poor.action()?.reason).toBe(
      "not enough budget left for a fix ($0.80 left under the delegation's ceiling); raise the budget or take over",
    );
    expect(poor.fixers()).toEqual([]);
  });

  test("the fix floor is $1.50 of what the reviewer left", async () => {
    const short = await reviewed();
    short.say("fake_2", "iterate", "x must be 2", 231);
    await syncOrg(short.deps);
    expect(short.action()?.reason).toBe(
      "not enough budget left for a fix ($1.49 left under the delegation's ceiling); raise the budget or take over",
    );
    expect(short.fixers()).toEqual([]);
    const enough = await reviewed();
    enough.say("fake_2", "iterate", "x must be 2", 230);
    await syncOrg(enough.deps);
    expect(enough.fixers()).toMatchObject([{ budgetCents: 150 }]);
  });

  test("a fixer that ends without a pull request puts the card in needs-you", async () => {
    const r = await reviewed();
    r.say("fake_2", "iterate", "x must be 2");
    await syncOrg(r.deps);
    const [fixer] = r.fixers();
    r.adapter.sessions.get(fixer!.nativeId)!.status = { state: "ended", failed: true, reason: "error" };
    await syncOrg(r.deps);
    expect(r.store.reviews()[TASK]?.status).toBe("needs-you");
  });
});

describe("handing a review to a person (#158)", () => {
  test("a HUMAN verdict puts the card in needs-you with the review summary", async () => {
    const r = await reviewed();
    r.say("fake_2", "human", "the schema change needs a decision");
    await syncOrg(r.deps);
    expect(r.action()).toMatchObject({ outcome: "human", reason: "the reviewer asked for a person" });
    expect(r.store.reviews()[TASK]).toMatchObject({
      status: "needs-you",
      summary: "the schema change needs a decision",
      pilot: "ada",
      pullRequest: PR,
    });
    expect(r.merges()).toEqual([]);
  });

  test("a review that never gave a verdict puts the card in needs-you with why", async () => {
    const r = await reviewed();
    r.adapter.sessions.get("fake_2")!.status = { state: "idle", reason: "end_turn" };
    await syncOrg(r.deps);
    expect(r.store.reviews()[TASK]).toMatchObject({
      status: "needs-you",
      reason: "the review ended without a verdict line",
    });
  });

  test("a running review shows as reviewing, and review off acts on nothing", async () => {
    const r = await reviewed();
    expect(r.store.reviews()[TASK]).toMatchObject({ status: "reviewing", round: 1 });
    r.say("fake_2", "merge");
    await syncOrg({ ...r.deps, review: undefined });
    expect(r.action()).toBeUndefined();
  });
});
