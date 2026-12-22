import { describe, expect, test } from "bun:test";
import { CI_WAIT_MS } from "@/worker/review-act.ts";
import { DIFF, FILES, HEAD_SHA, REQUIRE_CI } from "./fixtures/fake-github.ts";
import { CREDENTIALS, MERGING } from "./fixtures/review-acting.ts";
import { AT_NEW_HEAD, NEW_HEAD, NEW_TIP, ready } from "./fixtures/verdict-gate-world.ts";

const RUNNING = [{ status: "in_progress", conclusion: null, name: "ci", app: { id: 15368 } }];
const RED = [{ status: "completed", conclusion: "failure", name: "ci", app: { id: 15368 } }];
const BASE_MOVED = { commit: { sha: NEW_TIP } };
const changed = (filename: string) => ({ status: "ahead", total_commits: 1, files: [{ filename }] });

describe("pushes while the gate works (#326)", () => {
  test("a push between the gate's read and the merge is refused: the merge is pinned to the checked head", async () => {
    const r = await ready();
    r.gh.options.during = { merge: () => void (r.gh.options.pull = AT_NEW_HEAD) };
    await r.tick();
    expect(r.merged()).toEqual([HEAD_SHA]);
    expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("HTTP 409") });
  });

  test("a push while the files are listed is not judged: the next tick reads the new patch", async () => {
    const r = await ready();
    r.gh.options.during = {
      files: () => Object.assign(r.gh.options, { pull: AT_NEW_HEAD, diff: DIFF.replace("x = 1", "x = 2") }),
    };
    await r.tick();
    expect([r.action(), r.merged(), r.records()]).toEqual([undefined, [], []]);
    r.gh.options.during = undefined;
    await r.tick();
    expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("the patch changed") });
    expect(r.merged()).toEqual([]);
  });
});

describe("a rebase (#326)", () => {
  test("with the same patch carries the verdict, with a receipt, and merges at the new head", async () => {
    const r = await ready();
    Object.assign(r.gh.options, { pull: AT_NEW_HEAD, branch: BASE_MOVED, baseCompare: changed("other.ts") });
    await r.tick();
    expect(r.action()).toMatchObject({ outcome: "merge" });
    expect(r.merged()).toEqual([NEW_HEAD]);
    const [first, carried] = r.records();
    expect(carried).toMatchObject({
      supersedes: first?.id,
      headSha: NEW_HEAD,
      carry: { fromVerdict: first?.id, oldHead: HEAD_SHA, newHead: NEW_HEAD },
      coverage: { syncBase: NEW_TIP },
    });
    expect(r.records()).toHaveLength(2);
  });

  const stale: [string, object, string][] = [
    ["the base changed a covered file", { branch: BASE_MOVED, baseCompare: changed("src/x.ts") }, "base_touched"],
    ["the base comparison is cut", { branch: BASE_MOVED, baseCompare: { status: "diverged", files: [] } }, "base_"],
    ["a covered file's content changed", { files: [{ ...FILES[0], sha: "9".repeat(40) }] }, "coverage_stale"],
    ["the patch changed", { diff: DIFF.replace("x = 1", "x = 2") }, "the patch changed"],
  ];
  for (const [name, after, reason] of stale)
    test(`goes to a person when ${name}`, async () => {
      const r = await ready();
      Object.assign(r.gh.options, { pull: AT_NEW_HEAD, ...after });
      await r.tick();
      expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining(reason) });
      expect([r.merged(), r.records().length]).toEqual([[], 1]);
    });

  test("that leaves the head alone still goes to a person when the base changed a covered file", async () => {
    const r = await ready();
    Object.assign(r.gh.options, { branch: BASE_MOVED, baseCompare: changed("src/x.ts") });
    await r.tick();
    expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("base_touched") });
  });

  test("onto red CI goes to a person, and unreadable CI does too", async () => {
    for (const after of [{ runs: RED }, { checksStatus: 404 }]) {
      const r = await ready();
      Object.assign(r.gh.options, { pull: AT_NEW_HEAD, ...after });
      await r.tick();
      expect([r.action()?.outcome, r.merged()]).toEqual(["human", []]);
    }
  });

  test("onto pending CI waits, then merges once green, or goes to a person past the window", async () => {
    for (const [after, wait, outcome] of [
      [undefined, 1_000, "merge"],
      [RUNNING, CI_WAIT_MS + 1, "human"],
    ] as const) {
      const r = await ready({ rules: REQUIRE_CI });
      Object.assign(r.gh.options, { pull: AT_NEW_HEAD, runs: RUNNING });
      await r.tick();
      expect([r.action(), r.merged()]).toEqual([undefined, []]);
      r.gh.options.runs = after && [...after];
      await r.tick(wait);
      expect(r.action()?.outcome).toBe(outcome);
    }
  });

  test("with auto-merge off, or on an always-human path, goes to a person", async () => {
    const off = await ready({}, CREDENTIALS);
    off.gh.options.pull = AT_NEW_HEAD;
    await off.tick();
    expect(off.action()).toMatchObject({ outcome: "human", reason: "the reviewer passed it; auto-merge is off" });
    const path = ".github/workflows/ci.yml";
    const files = [{ filename: path, status: "modified" }];
    const guarded = await ready(
      { files, diff: DIFF.replaceAll("src/x.ts", path) },
      { policy: MERGING, ...CREDENTIALS },
    );
    guarded.gh.options.pull = AT_NEW_HEAD;
    await guarded.tick();
    expect(guarded.action()).toMatchObject({ outcome: "human", reason: `${path} always needs a person` });
    expect([off.merged(), guarded.merged()]).toEqual([[], []]);
  });

  test("two syncs at once carry once and merge once", async () => {
    const r = await ready();
    r.gh.options.pull = AT_NEW_HEAD;
    await Promise.all([r.tick(), r.tick(), r.tick()]);
    await r.tick();
    expect([r.merged(), r.records().length, r.action()?.outcome]).toEqual([[NEW_HEAD], 2, "merge"]);
  });

  test("a crash after the carry is stored, before the merge, merges on the next tick from that carry", async () => {
    const r = await ready();
    r.gh.options.pull = AT_NEW_HEAD;
    const update = r.deps.internal.update;
    r.deps.internal.update = (id, change) =>
      change.act ? Promise.reject(new Error("the sync died")) : update(id, change);
    await r.tick();
    expect([r.merged(), r.records().length, r.action()]).toEqual([[], 2, undefined]);
    r.deps.internal.update = update;
    await r.tick();
    expect([r.merged(), r.records().length, r.action()?.outcome]).toEqual([[NEW_HEAD], 2, "merge"]);
  });
});
