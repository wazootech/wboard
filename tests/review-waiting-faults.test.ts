import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { CI_WAIT_MS } from "@/worker/review-act.ts";
import type { RunUpdate } from "@/worker/run-update.ts";
import { type CheckRun, type FakeGitHubOptions, GREEN, HEAD_SHA } from "./fixtures/fake-github.ts";
import { reviewed } from "./fixtures/review-acting.ts";
import { CANCELLED, RED, type Reviewed, waiting } from "./fixtures/review-waiting.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";
import { AT_NEW_HEAD } from "./fixtures/verdict-gate-world.ts";

/** Facts are what GitHub answers during the wait and at its end, and what else changes at the end. */
interface Facts {
  during: FakeGitHubOptions;
  end: FakeGitHubOptions;
  change?: (r: Reviewed) => void;
}

const reviewedCommit = (runs: CheckRun[]) => ({ [HEAD_SHA]: runs });
const moved = { pull: AT_NEW_HEAD, runs: CANCELLED, commitRuns: reviewedCommit(GREEN) };
const unsettled = (r: Reviewed) => {
  const failed = scope({ status: "missing", failure: "github_unavailable", endRef: null, patchIdentity: null });
  r.seals[r.writer.id] = [seal({ runId: r.writer.id, scopes: [failed] })];
};
const FACTS: Record<string, Facts> = {
  "checks settle green": { during: { runs: CANCELLED }, end: { runs: GREEN } },
  "checks settle red": { during: { runs: CANCELLED }, end: { runs: RED } },
  "the evidence comes unsettled": { during: { runs: CANCELLED }, end: { runs: GREEN }, change: unsettled },
  "a moved head, reviewed commit green": { during: moved, end: { ...moved, runs: GREEN } },
  "a moved head, reviewed commit turns red": {
    during: moved,
    end: { ...moved, runs: GREEN, commitRuns: reviewedCommit(RED) },
  },
};

type Internal = Reviewed["deps"]["internal"];
/** FAULTS each pick the calls of one write or read on the path of a waiting review's record. */
const FAULTS: Record<string, [keyof Internal, (change: RunUpdate) => boolean]> = {
  "saving a record": ["appendVerdict", () => true],
  "keeping the first read": ["update", (c) => !!c.recording?.firstRead],
  "noting it is saved": ["update", (c) => c.recording?.state === "saved"],
  "noting the wait": ["update", (c) => !!c.waiting],
  "reading records": ["verdicts", () => true],
  "reading seals": ["sealsFor", () => true],
};

/** fail makes the picked calls throw, once or forever, until the returned function is called. */
function fail(r: Reviewed, [method, picked]: (typeof FAULTS)[string], once: boolean) {
  const internal = r.deps.internal as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const real = internal[method]!;
  let failed = false;
  internal[method] = async (...args) => {
    if (picked((args[1] ?? {}) as RunUpdate) && !(once && failed)) {
      failed = true;
      throw new Error(`${method} is down`);
    }
    return real(...args);
  };
  return () => void (internal[method] = real);
}

/** main is what the gate does with the final facts when nothing waited or failed. */
async function main({ end, change }: Facts) {
  const r = await reviewed();
  Object.assign(r.gh.options, end);
  change?.(r);
  r.say("fake_2", "merge");
  await syncOrg(r.deps);
  return r.merges().length;
}

async function run(facts: Facts, fault: string | undefined, once: boolean, when: string) {
  const w = await waiting(0, false, (r) => void Object.assign(r.gh.options, facts.during), {});
  let mend = () => {};
  const broken = () => fault && (mend = fail(w, FAULTS[fault]!, once));
  const sweep = async (later: number) => {
    w.now.at += later;
    await syncOrg(w.deps).catch(() => {});
  };
  if (when !== "at the end") broken();
  await sweep(0);
  await sweep(60_000);
  if (when === "during the wait") mend();
  Object.assign(w.gh.options, facts.end);
  facts.change?.(w);
  if (when === "at the end") broken();
  for (const later of [60_000, 60_000, CI_WAIT_MS, 60_000]) await sweep(later);
  return w;
}

let quiet: ReturnType<typeof spyOn>[] = [];
beforeAll(() => {
  quiet = (["error", "warn"] as const).map((level) => spyOn(console, level).mockImplementation(() => {}));
});
afterAll(() => quiet.forEach((spy) => spy.mockRestore()));

describe("no failure on the way to a record lets a wait merge what main would not (#140)", () => {
  for (const [name, facts] of Object.entries(FACTS))
    test(`when ${name}`, async () => {
      const merges = await main(facts);
      expect((await run(facts, undefined, false, "at the end")).merges()).toHaveLength(merges);
      const wrong: string[] = [];
      for (const fault of Object.keys(FAULTS))
        for (const once of [true, false])
          for (const when of ["during the wait", "at the end", "throughout"]) {
            const got = (await run(facts, fault, once, when)).merges().length;
            if (got > merges) wrong.push(`${fault}, ${once ? "once" : "forever"}, ${when}`);
          }
      expect(wrong).toEqual([]);
    });
});

test("a saved note that keeps failing makes the record again once, and still merges as main does", async () => {
  const facts = FACTS["checks settle green"]!;
  const w = await run(facts, "noting it is saved", false, "throughout");
  expect([w.merges().length, w.saved().length]).toEqual([1, 2]);
});
