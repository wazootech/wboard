import { describe, expect, test } from "bun:test";
import { AllowlistUnavailable } from "@/backend/review-policy/allowlist.ts";
import { reviewSettingsFor } from "@/backend/review-policy/reviewer.ts";
import type { Fetch } from "@/github/client.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { sweepMissedReviews } from "@/worker/review-sweep.ts";
import { world } from "./fixtures/review-world.ts";

describe("retrying a reviewer start (#183)", () => {
  const limited = (): Fetch => async () => new Response("no", { status: 403 });
  const config: Fetch = async () =>
    new Response("sources:\n  - search: is:open\nmodels:\n  allow: [claude-fable-5-2]\n");
  const flaky = (fail: { on: boolean }): Fetch => {
    return (url, init) => (fail.on ? limited()(url, init) : config(url, init));
  };
  const allowOnly = (fetcher: Fetch) => reviewSettingsFor({}, fetcher, "acme")!;

  test("a 403 on the first allowlist read leaves nothing reserved, and a later tick starts the review", async () => {
    const fail = { on: true };
    const base = allowOnly(flaky(fail));
    const { deps, finish, reviewers, adapter, now } = world({}, { allowedModels: base.allowedModels });
    finish();
    await syncOrg(deps);
    expect(reviewers()).toHaveLength(0);
    expect(adapter.sessions.size).toBe(1);
    now.at += 60_000;
    fail.on = false;
    await syncOrg(deps);
    expect(reviewers()).toMatchObject([{ state: "running" }]);
    expect(adapter.sessions.size).toBe(2);
  });

  test("the window ends, and then the review fails with the reason", async () => {
    const { deps, finish, reviewers, now } = world({}, { allowedModels: allowOnly(limited()).allowedModels });
    finish();
    await syncOrg(deps);
    expect(reviewers()).toHaveLength(0);
    now.at += 31 * 60_000;
    await syncOrg(deps);
    expect(reviewers()).toMatchObject([{ state: "failed" }]);
    expect(reviewers()[0]?.reason).toContain("tried for 30 minutes");
  });

  test("a 404 or a model that is not allowed fails at once", async () => {
    const missing = allowOnly(async () => new Response("no", { status: 404 })).allowedModels;
    for (const [allowedModels, reason] of [
      [missing, "wboard.yml does not exist"],
      [async () => ["other-model"], "is not in the org's model allowlist"],
    ] as const) {
      const { deps, finish, reviewers } = world({}, { allowedModels });
      finish();
      await syncOrg(deps);
      expect(reviewers()).toMatchObject([{ state: "failed" }]);
      expect(reviewers()[0]?.reason).toContain(reason);
    }
  });

  test("a racing sync and sweep start one reviewer once the allowlist reads", async () => {
    let reads = 0;
    const allowedModels = async () => {
      if (reads++ < 2) throw new AllowlistUnavailable("HTTP 429");
      return [];
    };
    const { deps, finish, reviewers, adapter } = world({}, { allowedModels });
    finish();
    await syncOrg(deps);
    expect(reviewers()).toHaveLength(0);
    await Promise.all([syncOrg(deps), sweepMissedReviews(deps)]);
    await sweepMissedReviews(deps);
    expect(reviewers()).toHaveLength(1);
    expect(adapter.sessions.size).toBe(2);
  });
});
