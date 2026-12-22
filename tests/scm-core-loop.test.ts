import { describe, expect, test } from "bun:test";
import { readReport } from "@/backend/goal.ts";
import { DEFAULT_REVIEW_POLICY } from "@/core/definition/policy.ts";
import { OVERRIDE_CATEGORIES, UNCONFIRMED_MERGE } from "@/core/log/override.ts";
import { PresenceStore } from "@/presence/store.ts";
import { parseInput } from "@/presence/input.ts";
import { handlePresence } from "@/presence/router.ts";
import { RunnerRegistry } from "@/presence/runners.ts";
import { problemWith } from "@/worker/override-checks.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { CI_WAIT_MS } from "@/worker/review-act.ts";
import { onForge, onGitHub } from "./fixtures/loop-providers.ts";
import { start } from "./fixtures/loop-start.ts";
import { PR, TASK } from "./fixtures/review-world.ts";

const MERGED = "the reviewer passed it, CI is green, and the policy allows the merge";

for (const [name, provider] of [
  ["GitHub", onGitHub],
  ["the fake provider", onForge],
] as const) {
  describe(`the core loop on ${name} (#251)`, () => {
    test("a pass merges at the reviewed head, once the policy allows it", async () => {
      const on = provider();
      const r = await start(on);
      expect(r.sealed.status).toBe("ready");
      expect(r.reviewer().review).toMatchObject({ head: on.head(), round: 1 });
      await r.say();
      expect(r.action()).toMatchObject({ outcome: "merge", reason: MERGED, deploy: "pending" });
      expect(on.merges()).toEqual([on.head()]);
      expect(r.verdicts.forWorkItem(TASK)).toHaveLength(1);
    });

    test("a pass under a delegation that grants no merge goes to a person", async () => {
      const on = provider();
      const r = await start(on);
      const value = { edit: true, shell: true, network: true, externalWrite: true, merge: false };
      r.grant({ bits: { value, layer: "one-run" } });
      await r.say();
      expect(r.action()).toMatchObject({ outcome: "human", reason: "the writer's delegation does not grant merge" });
      expect(on.merges()).toEqual([]);
    });

    test("with the default policy, auto-merge is off and a person merges", async () => {
      const on = provider();
      const r = await start(on, DEFAULT_REVIEW_POLICY);
      await r.say();
      expect(r.action()).toMatchObject({ outcome: "human", reason: "the reviewer passed it; auto-merge is off" });
      expect(on.merges()).toEqual([]);
    });

    test("a head moved to another patch goes to a person", async () => {
      const on = provider();
      const r = await start(on);
      on.pushAnother();
      await r.say();
      expect(r.action()).toMatchObject({
        outcome: "human",
        reason: "verdict_stale: the patch changed since the review",
      });
      expect(on.merges()).toEqual([]);
    });

    test("a reviewed patch carried to a new head merges there", async () => {
      const on = provider();
      const r = await start(on);
      const reviewed = on.head();
      on.rebase();
      expect(on.head()).not.toBe(reviewed);
      await r.say();
      expect(r.action()?.outcome).toBe("merge");
      expect(on.merges()).toEqual([on.head()]);
      expect(r.verdicts.forWorkItem(TASK).map((v) => v.carry?.newHead)).toContain(on.head());
    });

    test("red checks go to a person", async () => {
      const on = provider();
      const r = await start(on);
      on.checks("failed");
      await r.say();
      expect(r.action()).toMatchObject({ outcome: "human", reason: "the reviewer passed it, but CI is not green" });
      expect(on.merges()).toEqual([]);
    });

    test("pending checks wait, then go to a person", async () => {
      const on = provider();
      const r = await start(on);
      on.checks("pending");
      await r.say();
      expect(r.action()).toBeUndefined();
      r.now.at += CI_WAIT_MS;
      await syncOrg(r.deps);
      const reason = "checks_unavailable: the checks were cancelled, missing or never finished";
      expect(r.action()).toMatchObject({ outcome: "human", reason });
    });

    test("unreadable checks go to a person, at once when no retry would help", async () => {
      const on = provider();
      const r = await start(on);
      on.checks("unreadable");
      await r.say();
      // The detail differs: each provider words its own failure.
      expect(r.action()?.reason).toStartWith("wboard could not read the pull request: ");
      expect(on.merges()).toEqual([]);
    });

    test("an outage waits, then goes to a person", async () => {
      const on = provider();
      const r = await start(on);
      on.checks("down");
      await r.say();
      expect(r.action()).toBeUndefined();
      r.now.at += CI_WAIT_MS;
      await syncOrg(r.deps);
      expect(r.action()?.reason).toStartWith("wboard could not read the pull request: ");
    });

    test("a merge whose answer is lost but read back counts as merged", async () => {
      const on = provider();
      const r = await start(on);
      on.lose("answer");
      await r.say();
      expect(r.action()).toMatchObject({ outcome: "merge", deploy: "pending" });
    });

    test("a merge that cannot be confirmed goes to a person", async () => {
      const on = provider();
      const r = await start(on);
      on.lose("merge");
      await r.say();
      const reason = `acting on the review failed: ${UNCONFIRMED_MERGE}`;
      expect(r.action()).toMatchObject({ outcome: "human", reason });
    });

    // Known gap (no slice yet): the reason names GitHub whichever provider answered (gate.ts).
    test("a change the provider cannot merge goes to a person", async () => {
      const on = provider();
      const r = await start(on);
      on.unmergeable();
      await r.say();
      expect(r.action()?.reason).toBe("the reviewer passed it, but GitHub cannot merge it");
    });
  });
}

// The server's claim route is the same whatever provider holds the work item. The `claim` command then assigns through
// GitHub's adapter alone (commands/claim.ts), so assigning is covered by the contract cases, not here.
test("the claim route gives a work item to one person (#251)", async () => {
  const deps = {
    store: new PresenceStore(() => 1_000),
    runners: new RunnerRegistry(),
    verify: async (token: string) => token,
    broadcast: () => {},
  };
  const claim = async (login: string) => {
    const body = JSON.stringify({ session: `${login}:cli`, harness: "human" });
    const headers = { authorization: `Bearer ${login}` };
    const request = new Request("https://h/v1/presence/acme/app/7", { method: "PUT", headers, body });
    return (await handlePresence(request, deps)).status;
  };
  expect([await claim("ada"), await claim("bob")]).toEqual([200, 409]);
});

// Each of these says what core does today with the fake's own shapes. When a slice closes one, its test fails: remove
// it, and the workaround it names in fixtures/loop-providers.ts.
describe("known gaps: core still assumes GitHub (#251; the PR body lists the slice for each)", () => {
  test("a change link that is not github.com's starts no review (pull.ts)", async () => {
    const r = await start(onForge({ link: "https://forge.test/acme/app/changes/9" }));
    expect(r.reviewer()).toMatchObject({ state: "failed", reason: expect.stringContaining("not in") });
  });

  test("a writer cannot report another provider's link as done (goal.ts)", () => {
    expect(readReport("WBOARD: DONE https://forge.test/acme/app/changes/9")?.kind).not.toBe("done");
    expect(readReport(`WBOARD: DONE ${PR}`)?.kind).toBe("done");
  });

  test("an override of a 64 digit revision cannot be signed (override-checks.ts)", () => {
    const signing = { reasonCategory: OVERRIDE_CATEGORIES[0], why: "w", patchIdentity: "" };
    const wide = { ...signing, headSha: "a".repeat(64) } as Parameters<typeof problemWith>[0];
    expect(problemWith(wide)).toBe("not a commit SHA");
  });

  test("a revision ID that is not a 40 or 64 digit hash never merges (gate.ts)", async () => {
    const on = onForge({ opaque: true });
    const r = await start(on);
    await r.say();
    expect(r.action()).toMatchObject({ outcome: "human", reason: "the reviewed head commit is unknown" });
    expect(on.merges()).toEqual([]);
  });

  test("a work item whose repository is not `owner/repo` cannot be claimed (core/task.ts)", () => {
    expect(() => parseInput("group/sub/app#7", { session: "s", harness: "h" })).toThrow("owner/repo#123");
  });

  test("the reviewer is told a github.com address for any provider (material.ts)", async () => {
    const r = await start(onForge());
    expect(r.adapter.sessions.get("fake_2")!.spec.goal).toContain("https://github.com/acme/app is public");
  });
});
