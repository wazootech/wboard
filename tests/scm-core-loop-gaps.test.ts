import { describe, expect, test } from "bun:test";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { CI_WAIT_MS } from "@/worker/review-act.ts";
import { NO_MERGE } from "@/worker/review-gaps.ts";
import { type LoopProvider, onForge, onGitHub } from "./fixtures/loop-providers.ts";
import { start } from "./fixtures/loop-start.ts";

// The decision each gap leaves to a person, the same on both providers.

type Started = Awaited<ReturnType<typeof start>>;

/** Case is what goes missing after the review, and the code a person then gets, or none. */
type Case = [(on: LoopProvider, r: Started) => void, string | undefined];

const without = (capability: "merge") => (_on: LoopProvider, r: Started) => {
  const provider = r.deps.review!.provider;
  const has = provider.profile.has.filter((c) => c !== capability);
  const lacks = { ...provider.profile.lacks, [capability]: `no ${capability} here` };
  r.deps.review!.provider = { ...provider, profile: { ...provider.profile, has, lacks } };
};

const CASES: Record<string, Case> = {
  "absent checks": [(on) => on.checks("absent"), "human.checks.fact_absent"],
  "unreadable checks": [(on) => on.checks("unreadable"), "human.checks.fact_unknown"],
  "no required checks": [(on) => on.required(0), "human.checks.none_required"],
  "an unreadable list of required checks": [(on) => on.required("unknown"), "human.checks.required_unknown"],
  "unknown mergeability": [(on) => on.unsure(), "human.mergeability.fact_unknown"],
  "a change that cannot be merged": [(on) => on.unmergeable(), undefined],
  "red checks": [(on) => on.checks("failed"), undefined],
};

for (const [name, provider] of [
  ["GitHub", onGitHub],
  ["the fake provider", onForge],
] as const) {
  describe(`what a gap asks of a person on ${name} (#251)`, () => {
    /** settle acts on a pass, lets the wait run out, and gives what was stored. */
    const settle = async (change: Case[0], before?: (on: LoopProvider) => void) => {
      const on = provider();
      before?.(on);
      const r = await start(on);
      change(on, r);
      await r.say();
      r.now.at += CI_WAIT_MS;
      await syncOrg(r.deps);
      expect(on.merges()).toEqual([]);
      return r.action()!;
    };

    test.each(Object.entries(CASES))("%s", async (_name, [change, code]) => {
      const action = await settle(change);
      expect([action.outcome, action.ask?.code]).toEqual(["human", code]);
      expect(action).not.toHaveProperty("unmergeable");
    });

    test("beside a stronger reason it asks nothing", async () => {
      const touch = (on: LoopProvider) => on.touch(".github/workflows/ci.yml");
      const action = await settle((on) => on.checks("absent"), touch);
      expect(action.reason).toContain("always needs a person");
      expect(action.ask).toBeUndefined();
    });

    test("a provider without the merge capability is never asked to merge", async () => {
      const action = await settle(without("merge"));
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
  });
}
