import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { RunId } from "@/core/verdict/ids.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { signWaiver, waiverKey } from "@/core/seal/waiver.ts";
import { verdictContentHash } from "@/core/verdict/hash.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { CI_WAIT_MS } from "@/worker/review-act.ts";
import { GREEN, HEAD_SHA } from "./fixtures/fake-github.ts";
import { identityOf, reviewed } from "./fixtures/review-acting.ts";
import { CANCELLED, type Reviewed, waiting } from "./fixtures/review-waiting.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";
import { AT_NEW_HEAD, NEW_HEAD } from "./fixtures/verdict-gate-world.ts";

const WAIVER = "waiver_11111111-2222-3333-4444-555555555555";
const sealed = (r: Reviewed, id = "seal_w", over: object = {}) =>
  seal({ id, runId: r.writer.id, scopes: [scope({ endRef: HEAD_SHA, patchIdentity: identityOf() })], ...over });
const unsettled = (r: Reviewed) =>
  seal({
    id: "seal_w",
    runId: r.writer.id,
    scopes: [scope({ status: "missing", failure: "github_unavailable", endRef: null, patchIdentity: null })],
  });
const waiver = (r: Reviewed) =>
  signWaiver(waiverKey("s"), {
    id: WAIVER,
    org: "acme",
    runId: r.writer.id,
    sealId: "seal_w",
    patchIdentity: identityOf(),
    headSha: HEAD_SHA,
    scopes: ["o/r"],
    supersedes: 0,
    waivedBy: "prof_00000000-0000-0000-0000-000000000001",
    reasonCategory: "capture_unavailable",
    why: "checked by hand",
    whySalt: "0123456789abcdef0123456789abcdef",
    signedAt: r.now.at,
    expiresAt: r.now.at + 2 * CI_WAIT_MS,
  });

type Change = (r: Reviewed) => void;
const arrivals: [string, Change, Change][] = [
  ["a seal", (r) => (r.seals[r.writer.id] = []), (r) => (r.seals[r.writer.id] = [sealed(r)])],
  [
    "a recapture",
    (r) => (r.seals[r.writer.id] = [sealed(r)]),
    (r) => (r.seals[r.writer.id] = [sealed(r), sealed(r, "seal_x", { supersedesSealId: "seal_w" })]),
  ],
  [
    "a waiver",
    (r) => (r.seals[r.writer.id] = [unsettled(r)]),
    (r) => void (r.deps.internal.waiversFor = async () => [waiver(r)]),
  ],
];

/** failing makes every save of a verdict fail until the returned function is called. */
function failing(r: Reviewed) {
  const save = r.deps.internal.appendVerdict!;
  r.deps.internal.appendVerdict = async () => {
    throw new Error("registry down");
  };
  return () => void (r.deps.internal.appendVerdict = save);
}

const outcome = (r: Reviewed) => [r.action()?.outcome, r.action()?.reason, r.merges().length];

/** direct is the same review on checks that were green from the start. */
async function direct(before: Change) {
  const r = await reviewed({ runs: GREEN });
  before(r);
  r.say("fake_2", "merge");
  await syncOrg(r.deps);
  return r;
}

describe("a wait freezes nothing the decision reads (#140)", () => {
  let logged: ReturnType<typeof spyOn>;
  beforeEach(() => void (logged = spyOn(console, "error").mockImplementation(() => {})));
  afterEach(() => logged.mockRestore());

  for (const [name, before, during] of arrivals)
    test(`${name} that arrives during the wait counts as it would without one`, async () => {
      const w = await waiting(1, false, before);
      during(w);
      await w.settle(GREEN);
      const same = await direct((r) => (before(r), during(r)));
      expect(outcome(w)).toEqual(outcome(same));
      expect(w.merges()).toHaveLength(1);
    });

  test("a save that keeps failing goes to a person at the limit, as without a wait", async () => {
    const w = await waiting(1, false, (r) => void failing(r));
    expect(w.gates()).toEqual([]);
    await w.settle(CANCELLED, CI_WAIT_MS);
    expect(w.action()).toMatchObject({ outcome: "human" });
  });

  test("a save that fails once when the checks settle delays by one sweep, and never decides on the old", async () => {
    const w = await waiting();
    const mend = failing(w);
    await w.settle(GREEN);
    expect([w.action(), w.merges()]).toEqual([undefined, []]);
    mend();
    await w.settle(GREEN);
    expect(w.merges()).toHaveLength(1);
  });

  test("a record that could not be made again past the limit is not decided from", async () => {
    const w = await waiting();
    failing(w);
    await w.settle(GREEN, CI_WAIT_MS);
    expect(w.action()?.reason).toContain("no saved verdict record");
  });

  test("another review's newer record is left standing", async () => {
    const w = await waiting();
    const [mine] = w.saved();
    const save = w.deps.internal.appendVerdict!;
    // A review of the same round, so nothing but its being another run's keeps this one from taking it back.
    const get = w.deps.internal.get;
    w.deps.internal.get = (id) => get(id === "ws_other" ? w.run.id : id);
    const newer = { ...mine!, supersedes: mine!.id, verifier: { ...mine!.verifier, runId: "ws_other" as RunId } };
    const context = { definitionHash: newer.definitionHash, sourceHashes: [], envelopeHashes: [] };
    await save({ ...newer, id: `vrd_${verdictContentHash(newer)}` } as VerdictRecord, context);
    await w.settle(GREEN);
    expect(w.action()?.reason).toContain("a newer verdict superseded");
    expect(w.action()?.verdictId).toBeUndefined();
  });

  test("an altered record is not named after a wait either", async () => {
    const w = await waiting();
    const read = w.deps.internal.verdicts!;
    w.deps.internal.verdicts = async (task) => (await read(task)).map((v) => ({ ...v, recordedAt: 1 }));
    w.deps.review!.reader = async () => {
      throw new Error("no token");
    };
    await w.settle(CANCELLED, CI_WAIT_MS);
    expect(w.action()?.outcome).toBe("human");
    expect(w.action()?.verdictId).toBeUndefined();
  });
});

describe("one note per head, and only while it waits (#140)", () => {
  test("the reviewed commit's cancelled checks make it wait at a green head", async () => {
    const moved = { pull: AT_NEW_HEAD, commitRuns: { [HEAD_SHA]: CANCELLED }, runs: GREEN };
    const w = await waiting(1, false, (r) => Object.assign(r.gh.options, moved), {});
    expect(w.gates()).toMatchObject([{ detail: { checks: "unavailable", head_sha: NEW_HEAD } }]);
  });

  test("checks still running are a wait with nothing to note", async () => {
    const pending = { runs: [{ ...GREEN[0]!, status: "in_progress", conclusion: null }] };
    const w = await waiting(1, false, undefined, pending);
    expect([w.action(), w.gates()]).toEqual([undefined, []]);
  });

  test("a record that was altered is not named by the note", async () => {
    const w = await waiting(1, false, (r) => {
      const read = r.deps.internal.verdicts!;
      r.deps.internal.verdicts = async (task) => (await read(task)).map((v) => ({ ...v, recordedAt: 1 }));
    });
    expect(w.gates()).toEqual([]);
  });

  test("a head it waited at before is not noted again", async () => {
    const w = await waiting();
    for (const head of [NEW_HEAD, HEAD_SHA, NEW_HEAD]) {
      w.gh.options.pull = head === NEW_HEAD ? AT_NEW_HEAD : undefined;
      await w.settle(CANCELLED);
    }
    expect(w.gates().map((e) => e.detail.head_sha)).toEqual([HEAD_SHA, NEW_HEAD]);
  });

  test("a note that arrives after a sweep claimed the review is dropped", async () => {
    const w = await waiting();
    await w.settle(GREEN);
    const late = { head: NEW_HEAD, verdictId: "vrd_x", status: "pass" as const, at: w.now.at };
    await w.deps.internal.update(w.run.id, { waiting: late });
    expect(w.gates()).toHaveLength(2);
  });

  test("a review from before records were stamped waits without one", async () => {
    const w = await waiting(0);
    const update = w.deps.internal.update;
    w.deps.internal.update = (id, change) => {
      const { verdictRecord: _stamp, ...review } = change.review ?? {};
      return update(id, change.review ? { ...change, review: review as typeof change.review } : change);
    };
    await syncOrg(w.deps);
    expect([w.log.range(0, 500).filter((e) => e.kind === "gate_decided"), w.saved()]).toEqual([[], []]);
  });
});
