import { githubRepoReader } from "@/github/repo-reader.ts";
import { describe, expect, test } from "bun:test";
import { readFacts } from "@/backend/review-policy/facts.ts";
import { readMaterial } from "@/backend/review-policy/material.ts";
import { STOPPED_ACTING, UNCONFIRMED_MERGE } from "@/core/log/override.ts";
import { storable } from "@/worker/merge-grant.ts";
import { fakeGitHub, HEAD_SHA, MERGE_SHA as FAKE_MERGE } from "./fixtures/fake-github.ts";
import { session } from "./fixtures/run-world.ts";
import { overrideWorld, said, type Shown, refused } from "./fixtures/override-world.ts";
import { HEAD, MERGE_SHA, waiverWorld } from "./fixtures/waiver-world.ts";

const identity = await (await waiverWorld()).gateIdentity();

/** decidedWorld is a decision made from a verdict record about the fake pull request's head and patch. */
const decidedWorld = (
  record: { headSha?: string; patchIdentity?: string } = {},
  acted: { reason?: string; mergeAttempted?: boolean } = {},
) =>
  overrideWorld("human", {}, [{ headSha: HEAD, patchIdentity: identity, ...record }], {
    verdictId: "vd_0",
    ...acted,
  });

type World = Awaited<ReturnType<typeof overrideWorld>>;
const merge = (w: World) => Object.assign(w.gh, { merged: true, pullState: "closed" });

describe("recording after a merge by hand", () => {
  test("the event marks it, names the merge, and compares the merging account's ID", async () => {
    for (const [mergedBy, self] of [
      [42, true],
      [7, false],
      [null, "unknown"],
    ] as const) {
      const w = await decidedWorld();
      merge(w);
      w.gh.mergedBy = mergedBy;
      const shown = (await w.send("gate-override")).body;
      expect(shown).toMatchObject({ merge: { sha: MERGE_SHA, bySelf: self } });
      expect((await w.send("override-gate", { body: said(shown, { mergeSha: MERGE_SHA }) })).status).toBe(200);
      expect(w.events()[0]!.detail).toMatchObject({ after_merge: true, merge_sha: MERGE_SHA, merged_by_self: self });
      expect((await w.send("gate-override")).body.overrides).toMatchObject([{ merge: { bySelf: self } }]);
    }
  });

  test("one record before the merge and one after it, each once", async () => {
    const w = await decidedWorld();
    await w.send("override-gate");
    expect(w.events()[0]!.detail).not.toHaveProperty("after_merge");
    merge(w);
    const shown = (await w.send("gate-override")).body;
    const body = said(shown, { mergeSha: MERGE_SHA });
    const first = await w.send("override-gate", { body });
    const again = await w.send("override-gate", { body });
    expect([first.status, again.status, again.body.seq]).toEqual([200, 200, first.body.seq]);
    const other = await w.send("override-gate", { body: { ...body, why: "something else" } });
    expect(other).toMatchObject({ status: 409, body: { error: expect.stringContaining("already recorded") } });
    expect(w.events()).toHaveLength(2);
  });

  test("a merge since the preview is refused until it is read again", async () => {
    const w = await decidedWorld();
    const shown = (await w.send("gate-override")).body;
    merge(w);
    const got = await w.send("override-gate", { body: said(shown) });
    expect(got).toMatchObject({ status: 409, body: { error: expect.stringContaining("merged since the preview") } });
    expect(w.events()).toEqual([]);
  });

  test("closed without merging, or with no patch to read, stays refused", async () => {
    const closed = await decidedWorld();
    closed.gh.pullState = "closed";
    await refused(closed, 422, "not open");
    const empty = await decidedWorld();
    merge(empty);
    empty.gh.empty = true;
    await refused(empty, 422, "no live patch identity");
    const unnamed = await decidedWorld();
    merge(unnamed);
    unnamed.gh.mergeSha = null;
    await refused(unnamed, 422, "named no merge commit");
  });

  test("the merged head and patch must be the verdict record's, and there must be one", async () => {
    const cases: [World, string][] = [
      [await decidedWorld({ headSha: "d".repeat(40) }), "merged head is not"],
      [await decidedWorld({ patchIdentity: `wbdiff-v1:sha256:${"0".repeat(64)}` }), "merged patch is not"],
      [await overrideWorld(), "no verdict record"],
    ];
    for (const [w, says] of cases) {
      merge(w);
      await refused(w, 409, says);
    }
  });

  test("a merge wboard made, or may have made, is refused", async () => {
    const made = await decidedWorld();
    merge(made);
    const [decided] = made.events("gate_decided");
    const { actor, subject, definition_hash, observed_at } = decided!;
    const draft = { actor, subject, definition_hash, observed_at, activity: null, content_hashes: [] };
    const empty = { terminal_code: null, failure_reason: null, sensitive: null };
    made.log.append({ ...draft, ...empty, kind: "merge_recorded", detail: { merge_sha: MERGE_SHA } });
    await refused(made, 409, "wboard made this merge");
    // Stored before the flag, either reason tells; with it, the flag alone does.
    for (const acted of [
      { reason: `acting on the review failed: ${UNCONFIRMED_MERGE}` },
      { reason: `${STOPPED_ACTING}; check the pull request` },
      { mergeAttempted: true },
    ]) {
      const lost = await decidedWorld({}, acted);
      merge(lost);
      await refused(lost, 409, "may have made this merge");
    }
    const never = await decidedWorld({}, { reason: `${STOPPED_ACTING}; check`, mergeAttempted: false });
    merge(never);
    expect((await never.send("gate-override")).status).toBe(200);
  });

  test("the object checks the merge itself, at the write", async () => {
    const w = await decidedWorld({ headSha: "d".repeat(40) });
    const state = (await w.send("gate-override")).body;
    const post = (over: Partial<Shown> & { merged?: object }) => w.post({ ...state, ...over });
    const wrong = await post({ headSha: HEAD, patchIdentity: identity, merged: { sha: MERGE_SHA } });
    expect(wrong).toMatchObject({ status: 409, body: { error: expect.stringContaining("merged head is not") } });
    const sha = await post({ headSha: HEAD, patchIdentity: identity, merged: { sha: "my secret" } });
    expect(sha).toMatchObject({ status: 409, body: { error: expect.stringContaining("commit SHA") } });
    expect(w.events()).toEqual([]);
  });

  test("a waiver still refuses a merged pull request", async () => {
    const w = await waiverWorld();
    Object.assign(w.gh, { merged: true, pullState: "closed" });
    expect((await w.send("settlement-waiver")).status).toBe(422);
  });
});

test("every claim says whether a merge will be tried for it", () => {
  const sql = { exec: () => ({ toArray: () => [] }) } as unknown as Parameters<typeof storable>[0];
  const claim = { stage: "acting" as const, claim: "c", reason: "r", at: 0 };
  const flag = (outcome: "merge" | "human", refused?: "no_merge") =>
    storable(
      sql,
      { ...claim, outcome },
      session({}),
      () => undefined,
      () => refused,
    )?.mergeAttempted;
  expect([flag("merge"), flag("human"), flag("merge", "no_merge")]).toEqual([true, false, false]);
});

test("review facts and material refuse a merged pull request", async () => {
  const pull = { state: "closed", merged: true, merge_commit_sha: FAKE_MERGE, merged_by: { id: 1 } };
  const review = { pullRequest: "https://github.com/acme/app/pull/9", round: 1, writer: "ws_0", head: HEAD_SHA };
  const read = githubRepoReader({ fetch: fakeGitHub({ pull }).fetcher });
  await expect(readFacts(read, "acme/app#7", review)).rejects.toThrow("the pull request is not open");
  await expect(readMaterial("acme/app#7", 9, read)).rejects.toThrow("the pull request is not open");
});
