import { expect, test } from "bun:test";
import { type CarryLive, carryOf } from "@/core/verdict/carry.ts";
import { patchIdentityOf } from "@/core/verdict/diff-hash.ts";
import type { VerdictId } from "@/core/verdict/ids.ts";
import { syncHashOf } from "@/core/verdict/sync-hash.ts";
import { validateVerdict } from "@/core/verdict/validate.ts";
import { CONTEXT, producer, record } from "./verdict-fixture.ts";

const files = [{ path: "a.ts", sha: "s1" }];
const old = (over = {}) =>
  record({ coverage: { covers: ["a.ts"], syncHash: syncHashOf(files), syncBase: "b" }, ...over });
const live = (over: Partial<CarryLive> = {}): CarryLive => ({
  identity: "wbdiff-v1:sha256:abc",
  paths: ["a.ts"],
  files,
  baseTip: "b2",
  baseChanges: { paths: ["other.ts"], cut: false },
  headSha: "h2",
  baseSha: "b2",
  checkpointId: null,
  ...over,
});
const id = "vrd_2" as VerdictId;

test("a rebase with the same patch carries as a receipt", () => {
  const carried = carryOf(old(), live(), 9, id);
  expect(carried).toBeDefined();
  expect(carried).toMatchObject({
    id,
    supersedes: "vrd_1",
    headSha: "h2",
    baseSha: "b2",
    status: "pass",
    recordedAt: 9,
  });
  expect(carried?.carry).toEqual({ fromVerdict: "vrd_1", oldHead: "h", newHead: "h2", oldBase: "b", newBase: "b2" });
  expect(carried?.coverage).toEqual({ covers: ["a.ts"], syncHash: syncHashOf(files), syncBase: "b2" });
  expect(carried?.evidence).toEqual(old().evidence);
  expect(carried?.verifier).toEqual(old().verifier);
  expect(carried && validateVerdict(carried, CONTEXT)).toBeUndefined();
});

test("a carry names the seal at the new head, never the old head's (#326)", () => {
  const sealed = old({ checkpointId: "seal_old" });
  expect(carryOf(sealed, live({ checkpointId: "seal_new" }), 9, id)?.checkpointId).toBe("seal_new");
  expect(carryOf(sealed, live(), 9, id)?.checkpointId).toBeNull();
});

test("with real patch identities, a rebase carries and a tests-only or docs-only change does not (#326)", () => {
  const identity = (blocks: string[]) =>
    patchIdentityOf({ diff: blocks.join(""), changedFiles: blocks.length, maxFiles: 300, binaryShas: {} })!;
  const block = (path: string, at: number, index: string, line: string) =>
    `diff --git a/${path} b/${path}\nindex ${index} 100644\n--- a/${path}\n+++ b/${path}\n@@ -${at},0 +${at + 1} @@\n+${line}\n`;
  const code = (at: number, index: string) => block("a.ts", at, index, "x");
  const reviewed = identity([code(1, "111..222")]);
  // The base moved under the patch, so its offsets and blobs changed while its lines did not.
  const rebased = identity([code(40, "333..444")]);
  const verdict = old({ patchIdentity: reviewed });
  expect(carryOf(verdict, live({ identity: rebased }), 9, id)?.patchIdentity).toBe(reviewed);
  for (const path of ["tests/a.test.ts", "docs/a.md"]) {
    const changed = identity([code(1, "111..222"), block(path, 1, "555..666", "y")]);
    expect(carryOf(verdict, live({ identity: changed }), 9, id)).toBeUndefined();
  }
});

test("upstream touching a covered file does not carry", () => {
  const touched = live({ baseChanges: { paths: ["a.ts"], cut: false } });
  expect(carryOf(old(), touched, 9, id)).toBeUndefined();
});

test("a changed identity (tests or docs only), a null identity or the same head does not carry", () => {
  expect(carryOf(old(), live({ identity: "wbdiff-v1:sha256:other" }), 9, id)).toBeUndefined();
  expect(carryOf(old(), live({ identity: null }), 9, id)).toBeUndefined();
  expect(carryOf(old(), live({ headSha: "h" }), 9, id)).toBeUndefined();
});

test("a host verdict carries and keeps its placement", () => {
  const local = old({ verifier: producer({ placement: "local" }) });
  expect(carryOf(local, live(), 9, id)?.verifier.placement).toBe("local");
});
