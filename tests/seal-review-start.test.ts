import { describe, expect, test } from "bun:test";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";
import { HEAD_SHA } from "./fixtures/fake-github.ts";
import { world } from "./fixtures/review-world.ts";

describe("a reviewer starts only on settled evidence (#312)", () => {
  test("a settled seal starts the review", async () => {
    const { deps, finish, reviewers } = world();
    finish();
    await syncOrg(deps);
    expect(reviewers()).toMatchObject([{ state: "running" }]);
  });

  test("no seal yet starts nothing and reserves nothing; the next sweep starts it once the seal settles", async () => {
    const { deps, finish, reviewers, seals, writer } = world();
    seals[writer.id] = [];
    finish();
    await syncOrg(deps);
    expect(reviewers()).toEqual([]);
    seals[writer.id] = [seal({ runId: writer.id, scopes: [scope({ endRef: HEAD_SHA })] })];
    await syncOrg(deps);
    expect(reviewers()).toMatchObject([{ state: "running" }]);
  });

  test("a legacy writer starts as today", async () => {
    const { deps, finish, reviewers, seals, writer } = world({ legacy: true });
    seals[writer.id] = [];
    finish();
    await syncOrg(deps);
    expect(reviewers()).toMatchObject([{ state: "running" }]);
  });

  test("a provider_completed seal waits and reserves nothing", async () => {
    const { deps, finish, reviewers, seals, writer } = world();
    seals[writer.id] = [
      seal({ runId: writer.id, scopes: [scope({ status: "missing", failure: "github_unavailable" })] }),
    ];
    finish();
    await syncOrg(deps);
    expect(reviewers()).toEqual([]);
  });

  test("a failed settlement reserves a failed review with the reason", async () => {
    const { deps, finish, reviewers, seals, writer } = world();
    seals[writer.id] = [
      seal({ runId: writer.id, scopes: [scope({ status: "error", failure: "github_unavailable" })] }),
    ];
    finish();
    await syncOrg(deps);
    expect(reviewers()).toMatchObject([
      { state: "failed", reason: "evidence unsettled (github_unavailable), so a person reviews" },
    ]);
  });
});
