import { describe, expect, test } from "bun:test";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { CI_WAIT_MS } from "@/worker/review-act.ts";
import { HEAD_SHA } from "./fixtures/fake-github.ts";
import { identityOf, reviewed } from "./fixtures/review-acting.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";
import { AT_NEW_HEAD, ready, waiverAt } from "./fixtures/verdict-gate-world.ts";

/** serving answers the gate's read of the records with `change` of what is stored. */
async function serving(change: (stored: VerdictRecord[]) => VerdictRecord[]) {
  const r = await ready();
  const read = r.deps.internal.verdicts!;
  r.deps.internal.verdicts = async (task) => change(await read(task));
  return r;
}

describe("a record the gate cannot use (#326)", () => {
  const newer = (stored: VerdictRecord[], run: string) =>
    stored.flatMap((v) => [v, { ...v, id: `${v.id}2`, supersedes: v.id, verifier: { ...v.verifier, runId: run } }]);
  const cases: [string, (stored: VerdictRecord[]) => VerdictRecord[], string][] = [
    ["superseded by another review's", (s) => newer(s, "ws_later") as VerdictRecord[], "superseded"],
    ["corrupt", (s) => s.map((v) => ({ ...v, coverage: undefined }) as never), "could not"],
    ["not this review's", (s) => s.map((v) => ({ ...v, verifier: { ...v.verifier, runId: "ws_old" as never } })), "no"],
    ["missing", () => [], "no saved verdict record"],
  ];
  for (const [name, change, reason] of cases)
    test(`goes to a person past the window when it is ${name}`, async () => {
      const r = await serving(change);
      await r.tick();
      r.now.at += CI_WAIT_MS + 1;
      await r.tick();
      expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining(reason) });
      expect(r.merged()).toEqual([]);
    });

  test("waits, then goes to a person, when the records cannot be read", async () => {
    const r = await ready();
    r.deps.internal.verdicts = () => Promise.reject(new Error("registry down"));
    await r.tick();
    expect(r.action()).toBeUndefined();
    await r.tick(CI_WAIT_MS + 1);
    expect([r.action()?.outcome, r.merged()]).toEqual(["human", []]);
  });

  test("a MERGE with notes wboard did not get goes to a person, and starts no fixer", async () => {
    const r = await reviewed();
    r.say("fake_2", "merge", "", 50, null);
    await syncOrg(r.deps);
    expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("notes") });
    expect([r.merges(), r.fixers()]).toEqual([[], []]);
  });
});

describe("a seal that does not settle the patch (#314, #326)", () => {
  const failed = (runId: string) =>
    seal({
      id: "seal_w",
      runId,
      scopes: [scope({ status: "error", failure: "diff_incomplete", endRef: null, patchIdentity: null })],
    });
  const drifted = (runId: string) =>
    seal({ id: "seal_w", runId, scopes: [scope({ endRef: "f".repeat(40), patchIdentity: "wbdiff-v1:sha256:bb" })] });
  const cases = [
    ["a failed capture", (id: string) => [failed(id)], "seal_w"],
    ["a seal of an earlier patch", (id: string) => [drifted(id)], "seal_w"],
    ["no seal at all", () => [], null],
  ] as const;
  for (const [name, seals, sealId] of cases) {
    test(`${name} goes to a person without a waiver, and merges with one for this patch`, async () => {
      for (const [waived, patch, outcome] of [
        [false, undefined, "human"],
        [true, "wbdiff-v1:sha256:other", "human"],
        [true, undefined, "merge"],
      ] as const) {
        const r = await ready();
        const id = r.writer.id;
        r.seals[id] = [...seals(id)];
        const over = patch ? { patchIdentity: patch } : {};
        r.deps.internal.waiversFor = async () => (waived ? [waiverAt(id, r.now.at, sealId, over)] : []);
        await r.tick();
        expect([name, r.action()?.outcome]).toEqual([name, outcome]);
        expect(r.merged()).toEqual(outcome === "merge" ? [HEAD_SHA] : []);
        if (outcome === "merge") expect(r.action()?.waiverId).toStartWith("waiver_");
      }
    });
  }

  test("a seal superseded since the record proves nothing", async () => {
    const r = await ready();
    const id = r.writer.id;
    const first = seal({ id: "seal_w", runId: id, scopes: [scope({ endRef: HEAD_SHA, patchIdentity: identityOf() })] });
    // The record names the first seal; a later capture replaced it before the gate read the seals again.
    r.deps.internal.sealsFor = async () =>
      r.records().length === 0 ? [first] : [first, seal({ id: "seal_x", runId: id, supersedesSealId: "seal_w" })];
    await r.tick();
    expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("evidence_unsettled") });
  });
});

describe("a review from before the stamp (#326)", () => {
  test("keeps the old gate: it merges at its head without a record, and not after a push", async () => {
    for (const [pull, outcome] of [
      [undefined, "merge"],
      [AT_NEW_HEAD, "human"],
    ] as const) {
      const r = await ready();
      const update = r.deps.internal.update;
      r.deps.internal.update = (id, change) => {
        const { verdictRecord: _stamp, ...review } = change.review ?? {};
        return update(id, change.review ? { ...change, review: review as never } : change);
      };
      r.deps.internal.verdicts = () => Promise.reject(new Error("not read"));
      r.gh.options.pull = pull;
      await r.tick();
      expect(r.action()?.outcome).toBe(outcome);
    }
  });
});
