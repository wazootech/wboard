import { describe, expect, test } from "bun:test";
import { NO_REQUIRED_CHECKS } from "@/backend/review-policy/gate.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { CI_WAIT_MS } from "@/worker/review-act.ts";
import { type LoopProvider, onForge, onGitHub } from "./fixtures/loop-providers.ts";
import { start } from "./fixtures/loop-start.ts";
import { TASK } from "./fixtures/review-world.ts";

// Every way a passed review must not merge, the same on both providers.

type Started = Awaited<ReturnType<typeof start>>;

/** Case is what changes after the review, or before it, and the reason a person then reads. */
interface Case {
  before?: (on: LoopProvider) => void;
  after?: (on: LoopProvider, r: Started) => void;
  /** waits says nothing is decided until the CI wait runs out. */
  waits?: boolean;
  reason: string;
}

const NOT_GREEN = "the reviewer passed it, but CI is not green";
const UNREAD = "wboard could not read the pull request: ";

const CASES: Record<string, Case> = {
  "a carried head with red checks": {
    after: (on) => {
      on.rebase();
      on.checks("failed");
    },
    reason: NOT_GREEN,
  },
  "a carried head with pending checks": {
    after: (on) => {
      on.rebase();
      on.checks("pending");
    },
    waits: true,
    reason: "checks_unavailable: ",
  },
  "no required checks": { after: (on) => on.required(0), reason: NO_REQUIRED_CHECKS },
  "unknown required checks": { after: (on) => on.required("unknown"), reason: UNREAD },
  "a list of changed files cut short": { after: (on) => on.shortList(), reason: UNREAD },
  "an always-human path": {
    before: (on) => on.touch(".github/workflows/ci.yml"),
    reason: ".github/workflows/ci.yml always needs a person",
  },
  "unsettled evidence": {
    after: (_on, r) => void (r.deps.internal.sealsFor = async () => []),
    reason: "evidence_unsettled: ",
  },
  "a stale verdict": { after: (on) => on.moveBase(), reason: "base_touched: " },
  "a change from a fork": { after: (on) => on.fork(), reason: `${UNREAD}the pull request comes from a fork` },
  "another branch": { after: (on) => on.otherBranch(), reason: `${UNREAD}the pull request is not from wboard-7` },
};

for (const [name, provider] of [
  ["GitHub", onGitHub],
  ["the fake provider", onForge],
] as const) {
  describe(`what the core loop will not merge on ${name} (#251)`, () => {
    test.each(Object.entries(CASES))("%s goes to a person", async (_name, row) => {
      const on = provider();
      row.before?.(on);
      const r = await start(on);
      row.after?.(on, r);
      await r.say();
      if (row.waits) {
        expect(r.action()).toBeUndefined();
        r.now.at += CI_WAIT_MS;
        await syncOrg(r.deps);
      }
      expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining(row.reason) });
      expect(on.merges()).toEqual([]);
    });

    test("a refused merge is not counted as merged", async () => {
      const on = provider();
      const r = await start(on);
      on.refuse();
      await r.say();
      const reason = expect.stringContaining("refused the merge");
      expect(r.action()).toMatchObject({ outcome: "human", reason, mergeAttempted: false });
      expect(r.action()?.mergeSha).toBeUndefined();
      expect(r.store.reviews()[TASK]?.status).toBe("needs-you");
    });

    test("unknown mergeability waits, then merges once the provider says yes", async () => {
      const on = provider();
      const r = await start(on);
      on.unsure();
      await r.say();
      expect(r.action()).toBeUndefined();
      on.sure();
      await syncOrg(r.deps);
      expect(r.action()?.outcome).toBe("merge");
    });

    test("a push during the read waits, and the new patch goes to a person", async () => {
      const on = provider();
      const r = await start(on);
      on.pushDuringRead();
      await r.say();
      expect(r.action()).toBeUndefined();
      await syncOrg(r.deps);
      expect(r.action()?.reason).toBe("verdict_stale: the patch changed since the review");
      expect(on.merges()).toEqual([]);
    });
  });
}
