import { describe, expect, test } from "bun:test";
import { scopeFor } from "@/backend/review-policy/seal-scope.ts";
import type { Verdict } from "@/backend/review-policy/verdict.ts";
import type { NativeStatus } from "@/backend/contract.ts";
import { readReport } from "@/backend/goal.ts";
import { DEFAULT_REVIEW_POLICY, type ReviewPolicy } from "@/core/definition/policy.ts";
import { UNCONFIRMED_MERGE } from "@/core/log/override.ts";
import { PresenceStore } from "@/presence/store.ts";
import { parseInput } from "@/presence/input.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { CI_WAIT_MS } from "@/worker/review-act.ts";
import { NO_MERGE } from "@/worker/review-gaps.ts";
import { type LoopProvider, onForge, onGitHub } from "./fixtures/loop-providers.ts";
import { MERGING } from "./fixtures/review-acting.ts";
import { PR, TASK, world } from "./fixtures/review-world.ts";
import { seal } from "./fixtures/seal-fixtures.ts";

/** start runs the writer to done, seals what it pushed, and starts its reviewer. */
async function start(on: LoopProvider, policy: ReviewPolicy = MERGING) {
  const w = world({}, { ...on.settings, policy });
  const writer = { ...w.writer, done: on.link, endedAt: w.now.at };
  const sealed = (await scopeFor(w.deps.review!, writer, w.now.at))!;
  w.deps.internal.sealsFor = async (runId) => [seal({ runId, scopes: [sealed] })];
  w.finish({ state: "idle", reason: "end_turn", report: { kind: "done", detail: on.link } });
  await syncOrg(w.deps);
  /** say ends the reviewer with `verdict` and lets wboard act. */
  const say = async (verdict: Verdict = "merge") => {
    const review = { verdict, summary: "", findings: { blocking: 0, minor: 0, nit: 0, items: [] } };
    w.adapter.sessions.get("fake_2")!.status = { state: "idle", reason: "end_turn", review } as NativeStatus;
    w.now.at += 1_000;
    await syncOrg(w.deps);
  };
  const reviewer = () => w.reviewers()[0]!;
  const action = () => reviewer().review?.action;
  return { ...w, sealed, say, reviewer, action };
}

const MERGED = "the reviewer passed it, CI is green, and the policy allows the merge";

for (const [name, provider] of [
  ["GitHub", onGitHub],
  ["the fake provider", onForge],
] as const) {
  describe(`the core loop on ${name} (#251)`, () => {
    test("a claim holds for one person, and the provider assigns a free item once", async () => {
      const { write, directory } = provider().writer;
      const presence = new PresenceStore(() => 1_000);
      const claim = (login: string) =>
        presence.put(login, parseInput(TASK, { session: `${login}:cli`, harness: "human" })).ok;
      expect([claim("ada"), claim("bob")]).toEqual([true, false]);
      const item = { repo: (await directory.resolve("acme/app"))!, kind: "issue" as const, id: "7" };
      const assign = () => write.assign({ item, account: "ada", handle: "ada", onlyIfFree: true });
      expect([await assign(), await assign()]).toMatchObject([
        { value: { assigned: true } },
        { value: { assigned: false } },
      ]);
    });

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

    /** settle acts on a pass, lets the wait run out, and gives what was stored. */
    const settle = async (change: (on: LoopProvider, r: Awaited<ReturnType<typeof start>>) => void) => {
      const on = provider();
      const r = await start(on);
      change(on, r);
      await r.say();
      r.now.at += CI_WAIT_MS;
      await syncOrg(r.deps);
      expect(on.merges()).toEqual([]);
      return r.action();
    };

    test("absent checks leave a person a named decision", async () => {
      const action = await settle((on) => on.checks("absent"));
      expect(action).toMatchObject({ outcome: "human", ask: { code: "human.checks.fact_absent" } });
      expect(action?.reason).toStartWith("checks_unavailable: ");
    });

    test("unknown mergeability leaves a person a named decision", async () => {
      const action = await settle((on) => on.unsure());
      expect(action).toMatchObject({ outcome: "human", ask: { code: "human.mergeability.fact_unknown" } });
    });

    test("a provider without the merge capability is never asked to merge", async () => {
      const action = await settle((_on, r) => {
        const provider = r.deps.review!.provider;
        const has = provider.profile.has.filter((c) => c !== "merge");
        const profile = { ...provider.profile, has, lacks: { ...provider.profile.lacks, merge: "no merge here" } };
        r.deps.review!.provider = { ...provider, profile };
      });
      const ask = { code: "human.merge.capability_lacking" };
      expect(action).toMatchObject({ outcome: "human", reason: NO_MERGE, ask, noObjection: true });
    });

    test("a merge the provider does not grant names that decision", async () => {
      const on = provider();
      const r = await start(on);
      const write = r.deps.review!.provider.write;
      const merge = async () => ({ ok: false, refusal: "not_granted", detail: "none" }) as const;
      r.deps.review!.provider = { ...r.deps.review!.provider, write: { ...write, merge } };
      await r.say();
      const ask = { code: "human.merge.write_not_granted" };
      expect(r.action()).toMatchObject({ outcome: "human", ask, noObjection: true });
      expect(r.action()?.reason).toContain("no merge credential");
    });

    test("unreadable checks go to a person, at once when no retry would help", async () => {
      const on = provider();
      const r = await start(on);
      on.checks("unreadable");
      await r.say();
      // The detail differs: each provider words its own failure.
      expect(r.action()?.reason).toStartWith("wboard could not read the pull request: ");
      expect(r.action()?.ask?.code).toBe("human.checks.fact_unknown");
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

    // Known gap (#250, S8 to S10): the reason names GitHub whichever provider answered (gate.ts).
    test("a change the provider cannot merge goes to a person", async () => {
      const on = provider();
      const r = await start(on);
      on.unmergeable();
      await r.say();
      expect(r.action()?.reason).toBe("the reviewer passed it, but GitHub cannot merge it");
    });
  });
}

// Each of these says what core does today with the fake's own shapes. When a slice closes one, its test fails: remove
// it, and the workaround it names in fixtures/loop-providers.ts.
describe("known gaps: core still assumes GitHub (#250 slices S8 to S10)", () => {
  test("a change link that is not github.com's starts no review (pull.ts)", async () => {
    const r = await start(onForge({ link: "https://forge.test/acme/app/changes/9" }));
    expect(r.reviewer()).toMatchObject({ state: "failed", reason: expect.stringContaining("not in") });
  });

  test("a writer cannot report another provider's link as done (goal.ts)", () => {
    expect(readReport("WBOARD: DONE https://forge.test/acme/app/changes/9")?.kind).not.toBe("done");
    expect(readReport(`WBOARD: DONE ${PR}`)?.kind).toBe("done");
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
