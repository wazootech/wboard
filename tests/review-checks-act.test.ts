import { describe, expect, test } from "bun:test";
import { ACTIONS_APP_ID } from "@/backend/review-policy/ci.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { CI_WAIT_MS } from "@/worker/review-act.ts";
import { DEPLOY_WAIT_MS } from "@/worker/review-followup.ts";
import { type CheckRun, type FakeGitHubOptions, GREEN } from "./fixtures/fake-github.ts";
import { reviewed } from "./fixtures/review-acting.ts";
import { TASK } from "./fixtures/review-world.ts";

const E2E: CheckRun = { name: "e2e", app: { id: 4242 }, status: "completed", conclusion: "success" };
const requires = (check: object) => [
  { type: "required_status_checks", parameters: { required_status_checks: [check] } },
];
const CANCELLED: CheckRun[] = [{ ...GREEN[0]!, conclusion: "cancelled" }];
const QUEUED_SUITE = [{ status: "queued", app: { id: ACTIONS_APP_ID }, latest_check_runs_count: 0 }];
const UNAVAILABLE = expect.stringContaining("checks_unavailable");

/** passedReview runs a review to MERGE on the given GitHub and syncs once. */
async function passedReview(github: FakeGitHubOptions) {
  const r = await reviewed(github);
  r.say("fake_2", "merge");
  await syncOrg(r.deps);
  return r;
}

describe("checks that are not all there never read as green (#170)", () => {
  test("a required check not created yet waits, then merges once it passes", async () => {
    const r = await passedReview({ rules: requires({ context: "e2e" }) });
    expect(r.action()).toBeUndefined();
    r.gh.options.runs = [...GREEN, E2E];
    await syncOrg(r.deps);
    expect(r.action()?.outcome).toBe("merge");
    const calls = r.gh.calls.map((call) => new URL(call.url).pathname);
    expect(calls).toContain("/repos/acme/app/rules/branches/main");
    expect(calls).toContain("/repos/acme/app/branches/main");
  });

  const late: [string, FakeGitHubOptions][] = [
    ["a required check never created", { rules: requires({ context: "e2e" }) }],
    ["a required check from the wrong App", { rules: requires({ context: "e2e", integration_id: 1 }), runs: [E2E] }],
    ["a workflow suite still queued", { suites: QUEUED_SUITE }],
    ["cancelled checks", { runs: CANCELLED }],
    ["no checks at all", { runs: [] }],
  ];
  for (const [name, github] of late)
    test(`${name} waits, then goes to a person as checks_unavailable, never a merge`, async () => {
      const r = await passedReview(github);
      expect(r.action()).toBeUndefined();
      r.now.at += CI_WAIT_MS + 1;
      await syncOrg(r.deps);
      expect(r.action()).toMatchObject({ outcome: "human", reason: UNAVAILABLE });
      expect(r.merges()).toEqual([]);
      expect(r.store.reviews()[TASK]).toMatchObject({ status: "needs-you", reason: UNAVAILABLE });
    });

  test("cancelled checks alone never send the writer to iterate", async () => {
    const r = await passedReview({ runs: CANCELLED });
    r.now.at += CI_WAIT_MS + 1;
    await syncOrg(r.deps);
    expect(r.action()?.outcome).toBe("human");
    expect(r.fixers()).toEqual([]);
  });

  test("a rules read that fails transiently is retried, then merges once it succeeds", async () => {
    const r = await passedReview({ rulesStatus: 503 });
    expect(r.action()).toBeUndefined();
    r.now.at += 60_000;
    r.gh.options.rulesStatus = undefined;
    await syncOrg(r.deps);
    expect(r.action()?.outcome).toBe("merge");
  });

  test("a refused rules read is unknown: a person decides, and nothing merges", async () => {
    const r = await passedReview({ rulesStatus: 404 });
    expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("/rules/branches/main") });
    expect(r.merges()).toEqual([]);
  });
});

describe("the deploy check waits for every check on the merge commit (#170)", () => {
  /** merged merges a passed review, with the given checks on the merge commit. */
  async function merged(github: FakeGitHubOptions) {
    const r = await passedReview(github);
    expect(r.action()).toMatchObject({ outcome: "merge", deploy: "pending" });
    return r;
  }

  test("a workflow suite still queued keeps the deploy pending, not passed", async () => {
    const r = await merged({ deploySuites: QUEUED_SUITE });
    await syncOrg(r.deps);
    expect(r.action()?.deploy).toBe("pending");
    r.gh.options.deploySuites = undefined;
    await syncOrg(r.deps);
    expect(r.action()?.deploy).toBe("passed");
  });

  const unavailable: [string, FakeGitHubOptions][] = [
    ["no checks", { deployRuns: [] }],
    ["cancelled checks", { deployRuns: CANCELLED }],
    ["a suite that never starts", { deploySuites: QUEUED_SUITE }],
  ];
  for (const [name, github] of unavailable)
    test(`${name} after the wait is unavailable, not failed, and needs a person`, async () => {
      const r = await merged(github);
      r.now.at += DEPLOY_WAIT_MS + 1;
      await syncOrg(r.deps);
      expect(r.action()?.deploy).toBe("unavailable");
      expect(r.store.reviews()[TASK]).toMatchObject({
        status: "needs-you",
        deploy: "unavailable",
        reason: UNAVAILABLE,
      });
    });

  test("the merge commit is not held to the pull request's required checks", async () => {
    const r = await passedReview({ rules: requires({ context: "e2e" }), runs: [...GREEN, E2E] });
    expect(r.action()).toMatchObject({ outcome: "merge", deploy: "passed" });
  });
});
