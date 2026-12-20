import { expect, test } from "bun:test";
import { type LiveState, staleness } from "@/core/verdict/staleness.ts";
import { syncHashOf } from "@/core/verdict/sync-hash.ts";
import { record } from "./verdict-fixture.ts";

const files = [{ path: "a.ts", sha: "s1" }];
const verdict = () => record({ coverage: { covers: ["a.ts"], syncHash: syncHashOf(files), syncBase: "b" } });
const live = (over: Partial<LiveState> = {}): LiveState => ({
  identity: "wbdiff-v1:sha256:abc",
  paths: ["a.ts"],
  files,
  baseTip: "b",
  baseChanges: undefined,
  ...over,
});

test("an unchanged verdict is fresh", () => expect(staleness(verdict(), live())).toEqual({ stale: false }));

test("a covered path changed on the head is stale", () => {
  const changed = live({ files: [{ path: "a.ts", sha: "s2" }] });
  expect(staleness(verdict(), changed)).toEqual({ stale: true, reason: "coverage_stale" });
  expect(staleness(verdict(), live({ files: [] }))).toEqual({ stale: true, reason: "coverage_stale" });
});

test("a changed path outside covers is stale", () => {
  expect(staleness(verdict(), live({ paths: ["a.ts", "b.ts"] }))).toEqual({ stale: true, reason: "uncovered_path" });
});

test("a null identity is stale", () => {
  expect(staleness(verdict(), live({ identity: null }))).toEqual({ stale: true, reason: "no_identity" });
});

test("base side: covered path stale, uncovered path fine, cut or unread stale", () => {
  const moved = (baseChanges?: { paths: string[]; cut: boolean }) => live({ baseTip: "t", baseChanges });
  expect(staleness(verdict(), moved({ paths: ["a.ts"], cut: false }))).toEqual({ stale: true, reason: "base_touched" });
  expect(staleness(verdict(), moved({ paths: ["z.ts"], cut: false }))).toEqual({ stale: false });
  expect(staleness(verdict(), moved({ paths: [], cut: true }))).toEqual({ stale: true, reason: "base_unreadable" });
  expect(staleness(verdict(), moved(undefined))).toEqual({ stale: true, reason: "base_unreadable" });
});
