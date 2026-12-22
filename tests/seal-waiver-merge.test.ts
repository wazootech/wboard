import { describe, expect, test } from "bun:test";
import { cardReview } from "@/backend/review-policy/card.ts";
import { binaryShasOf } from "@/backend/review-policy/binary-shas.ts";
import { signWaiver, type UnsignedWaiver, waiverKey } from "@/core/seal/waiver.ts";
import { patchIdentityOf } from "@/core/verdict/diff-hash.ts";
import { hostStart } from "@/hosted/host-start.ts";
import type { RunMessage } from "@/presence/run-wire.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { reviewEvents } from "@/worker/review-events.ts";
import { createSealTables, saveSeal } from "@/worker/seal-rows.ts";
import { WaiverEvents } from "@/worker/waiver-events.ts";
import { handleWaivers } from "@/worker/waiver-route.ts";
import { WaiverStore } from "@/worker/waiver-store.ts";
import { DIFF, FILES, HEAD_SHA } from "./fixtures/fake-github.ts";
import { hostWorld, PR, TASK } from "./fixtures/host-world.ts";
import { CREDENTIALS, MERGING, reviewed } from "./fixtures/review-acting.ts";
import { session } from "./fixtures/run-world.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";

const SECRET = "test-secret";
const PERSON = "prof_00000000-0000-0000-0000-000000000001";
const UUID = "11111111-2222-3333-4444-555555555555";
const SALT = "0123456789abcdef0123456789abcdef";
const OTHER_DIFF = DIFF.replace("x = 1", "x = 2");

/** live is the patch identity the fake GitHub's diff gives, as facts.ts computes it. */
const live = (diff: string): string =>
  patchIdentityOf({
    diff,
    changedFiles: FILES.length,
    maxFiles: 300,
    binaryShas: binaryShasOf(FILES as never),
    modes: {},
  })!;

const unsettled = (runId: string) => [
  seal({
    id: "seal_w",
    runId,
    // A failed capture has neither a head nor an identity, as scopeFor stores it.
    scopes: [scope({ status: "missing", failure: "github_unavailable", endRef: null, patchIdentity: null })],
  }),
];
const waiverFor = (runId: string, now: number, over: Partial<UnsignedWaiver> = {}) =>
  signWaiver(waiverKey(SECRET), {
    id: `waiver_${UUID}`,
    org: "acme",
    runId,
    sealId: "seal_w",
    patchIdentity: live(DIFF),
    headSha: HEAD_SHA,
    scopes: ["o/r"],
    supersedes: 0,
    waivedBy: PERSON,
    reasonCategory: "capture_unavailable",
    why: "checked the diff by hand",
    whySalt: SALT,
    signedAt: now,
    expiresAt: now + 60 * 60_000,
    ...over,
  });

/** waived runs a writer to done with an unsettled seal and a waiver in a real store, then a MERGE review. */
async function waived(diff?: string) {
  const r = await reviewed({ ...(diff && { diff }) }, { policy: MERGING, ...CREDENTIALS });
  const id = r.writer.id;
  r.seals[id] = unsettled(id);
  createSealTables(r.sql, 0);
  saveSeal(r.sql, unsettled(id)[0]!);
  const store = new WaiverStore(r.sql, new WaiverEvents(r.log), SECRET, () => r.now.at);
  const waiver = store.record(waiverFor(id, r.now.at));
  r.deps.internal.waiversFor = async (run) => store.verifiedForRun(run);
  r.say("fake_2", "merge");
  await syncOrg(r.deps);
  return { r, store, waiver };
}

describe("a waiver opens the merge gate end to end (#314)", () => {
  test("merges, and the action and event carry the waiver id", async () => {
    const { r } = await waived();
    expect(r.action()).toMatchObject({ outcome: "merge", waiverId: `waiver_${UUID}` });
    expect(r.merges()).toHaveLength(1);
    const reviewer = r.reviewers()[0]!;
    expect(r.action()?.reason).toEndWith(`evidence waived by waiver_${UUID}`);
    expect(cardReview(reviewer)).toMatchObject({ status: "merged", waiverId: `waiver_${UUID}` });
    const events = reviewEvents(session({}), session({ review: { ...reviewer.review!, action: r.action() } }));
    expect(events.find((e) => e.kind === "gate_decided")?.over.detail).toMatchObject({ waiver_id: `waiver_${UUID}` });
  });

  test("no merge once the live patch differs from the waived one", async () => {
    const { r } = await waived(OTHER_DIFF);
    expect(r.action()).toMatchObject({ outcome: "human" });
    expect(r.action()?.waiverId).toBeUndefined();
    expect(r.merges()).toHaveLength(0);
  });

  test("a waiver withdrawn after the gate read it merges nothing, and the next sweep refuses it", async () => {
    const r = await reviewed({}, { policy: MERGING, ...CREDENTIALS });
    const id = r.writer.id;
    r.seals[id] = unsettled(id);
    createSealTables(r.sql, 0);
    saveSeal(r.sql, unsettled(id)[0]!);
    const store = new WaiverStore(r.sql, new WaiverEvents(r.log), SECRET, () => r.now.at);
    const waiver = store.record(waiverFor(id, r.now.at));
    // The gate reads the waivers twice: first with the seals, then for the stored verdict. Withdraw on the last read.
    let reads = 0;
    r.deps.internal.waiversFor = async (run) => {
      const read = store.verifiedForRun(run);
      if (++reads === 2) store.withdraw(run, waiver.id, PERSON);
      return read;
    };
    r.say("fake_2", "merge");
    await syncOrg(r.deps);
    expect(r.merges()).toHaveLength(0);
    expect(r.action()).toBeUndefined();
    r.deps.internal.waiversFor = async (run) => store.verifiedForRun(run);
    r.now.at += 1000;
    r.deps.acted?.clear();
    await syncOrg(r.deps);
    expect(r.action()).toMatchObject({ outcome: "human" });
    expect(r.merges()).toHaveLength(0);
  });

  test("a refused merge drops the waiver id", async () => {
    const r = await reviewed({ mergeStatus: 405 }, { policy: MERGING, ...CREDENTIALS });
    const id = r.writer.id;
    r.seals[id] = unsettled(id);
    r.deps.internal.waiversFor = async () => [waiverFor(id, r.now.at)];
    r.say("fake_2", "merge");
    await syncOrg(r.deps);
    expect(r.action()).toMatchObject({ outcome: "human" });
    expect(r.action()?.waiverId).toBeUndefined();
  });

  test("a host run never merges on a waiver", async () => {
    const answer = (run: RunMessage): string =>
      run.role.kind === "writer" ? `Opened it.\nWBOARD: DONE ${PR}` : "fine\nBLOCKERS: 0\nWBOARD: REVIEW MERGE";
    const w = hostWorld(answer, { policy: MERGING, ...CREDENTIALS });
    await hostStart(w.starts, { login: "ada", machine: "box", harness: "claude-code" }, TASK);
    await w.settle();
    const id = w.records()[0]!.id;
    const sweep = async () => {
      w.now.at += 1_000;
      await syncOrg(w.deps);
      await w.settle();
    };
    await sweep();
    w.seals[id] = unsettled(id);
    w.deps.internal.waiversFor = async () => [waiverFor(id, w.now.at)];
    await sweep();
    await sweep();
    const review = w.records().find((x) => x.review)?.review;
    expect(review?.action).toMatchObject({ outcome: "human" });
    expect(review?.action?.waiverId).toBeUndefined();
    expect(w.gh.calls.filter((c) => c.method === "PUT")).toHaveLength(0);
  });
});

describe("the waiver route", () => {
  test("POST records and GET lists, with no reason text; a refusal is a 409", async () => {
    const { r, store } = await waived();
    const run = r.writer.id;
    const get = await handleWaivers(new Request(`http://x/internal/waivers/?run=${run}`), store);
    const rows = (await get.json()) as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("checked the diff");
    const next = waiverFor(run, r.now.at, { id: `waiver_${UUID.replace("5555", "6666")}` });
    const post = new Request("http://x/internal/waivers/", { method: "POST", body: JSON.stringify(next) });
    expect((await handleWaivers(post, store)).status).toBe(200);
    const bad = new Request("http://x/internal/waivers/", {
      method: "POST",
      body: JSON.stringify({ ...next, why: "x" }),
    });
    expect((await handleWaivers(bad, store)).status).toBe(409);
    expect((await handleWaivers(new Request("http://x/internal/waivers/"), store)).status).toBe(400);
  });
});
