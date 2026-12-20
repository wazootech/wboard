import { expect, test } from "bun:test";
import { type CarryLive, carryOf } from "@/core/verdict/carry.ts";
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
