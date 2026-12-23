import { describe, expect, test } from "bun:test";
import { verdictContentHash } from "@/core/verdict/hash.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { CI_WAIT_MS } from "@/worker/review-act.ts";
import { DIFF, type FakeGitHubOptions, HEAD_SHA } from "./fixtures/fake-github.ts";
import { CREDENTIALS, identityOf, MERGING, reviewed } from "./fixtures/review-acting.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";
import { AT_NEW_HEAD, NEW_HEAD, ready, waiverAt } from "./fixtures/verdict-gate-world.ts";

type World = Awaited<ReturnType<typeof reviewed>>;

const CANCELLED = [{ status: "completed", conclusion: "cancelled", name: "ci", app: { id: 15368 } }];
const RUNNING = [{ status: "in_progress", conclusion: null, name: "ci", app: { id: 15368 } }];
const MOVED_PATCH = { pull: AT_NEW_HEAD, diff: DIFF.replace("x = 1", "x = 2") };

/** iterating is a world whose ITERATE review has ended and not yet been acted on. */
async function iterating(github: FakeGitHubOptions = {}, change?: (r: World) => void) {
  const r = await reviewed(github);
  change?.(r);
  r.say("fake_2", "iterate");
  await syncOrg(r.deps);
  return r;
}

/** stored makes the gate read `change` of the stored records. */
function stored(r: World, change: (records: VerdictRecord[]) => VerdictRecord[]) {
  const read = r.deps.internal.verdicts!;
  r.deps.internal.verdicts = async (task) => change(await read(task));
}

/** rehash gives an altered record the ID its content now has. */
const rehash = (v: VerdictRecord) => ({ ...v, id: `vrd_${verdictContentHash(v)}` as VerdictRecord["id"] });

/** atGate changes what the gate reads of the writer's run, once it has read the records. */
function atGate(r: World, change: (writer: unknown) => unknown) {
  let gate = false;
  stored(r, (records) => ((gate ||= records.length > 0), records));
  const get = r.deps.internal.get;
  r.deps.internal.get = async (id) =>
    gate && id === r.writer.id
      ? (change(await get(id)) as ReturnType<typeof get> extends Promise<infer T> ? T : never)
      : get(id);
}

describe("an ITERATE with no record (#326)", () => {
  const lost: [string, FakeGitHubOptions, Parameters<typeof reviewed>[3]][] = [
    ["the writer names no profile", {}, { profile: undefined }],
    ["review start could not read the base branch", { branch: { commit: {} } }, {}],
  ];
  for (const [name, github, writer] of lost) {
    test(`starts a fixer at the reviewed head when ${name}, and a MERGE says why it goes to a person`, async () => {
      for (const verdict of ["iterate", "merge"] as const) {
        const r = await reviewed(github, undefined, undefined, writer);
        r.say("fake_2", verdict);
        await syncOrg(r.deps);
        if (verdict === "iterate") expect([r.action()?.outcome, r.fixers().length]).toEqual(["iterate", 1]);
        else expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("no inputs for") });
        expect(r.merges()).toEqual([]);
      }
    });
  }

  test("goes to a person once the head moved", async () => {
    const r = await reviewed({}, undefined, undefined, { profile: undefined });
    r.gh.options.pull = AT_NEW_HEAD;
    r.say("fake_2", "iterate");
    await syncOrg(r.deps);
    expect([r.action()?.outcome, r.fixers()]).toEqual(["human", []]);
  });
});

describe("a fixer the record stops (#326)", () => {
  test("starts with the writer's profile when the record holds", async () => {
    const r = await iterating();
    expect(r.fixers().map((f) => f.profile)).toEqual(["prof_ada"]);
  });

  test("does not start once the patch changed", async () => {
    const r = await iterating({}, (w) => Object.assign(w.gh.options, MOVED_PATCH));
    expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("the patch changed") });
    expect(r.fixers()).toEqual([]);
  });

  test("does not start once the definition changed", async () => {
    const definition = { hash: "h2", envelope: "e2" };
    const r = await iterating({}, (w) => atGate(w, (run) => ({ ...(run as object), definition })));
    expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("definition_stale") });
    expect(r.fixers()).toEqual([]);
  });

  test("starts although the base branch cannot be read, and takes no carry over a rebase", async () => {
    const r = await iterating({}, (w) => Object.assign(w.gh.options, { pull: AT_NEW_HEAD, branch: { commit: {} } }));
    expect([r.action()?.outcome, r.fixers().length]).toEqual(["iterate", 1]);
    expect(r.verdicts.forWorkItem("acme/app#7")).toHaveLength(1);
  });

  test("does not start on a review from before the stamp once the head moved", async () => {
    const r = await reviewed();
    const update = r.deps.internal.update;
    r.deps.internal.update = (id, change) => {
      const { verdictRecord: _stamp, ...review } = change.review ?? {};
      return update(id, change.review ? { ...change, review: review as never } : change);
    };
    r.say("fake_2", "iterate");
    r.gh.options.pull = AT_NEW_HEAD;
    await syncOrg(r.deps);
    expect([r.action()?.outcome, r.fixers()]).toEqual(["human", []]);
  });
});

describe("the stored record is checked before it is used (#326)", () => {
  const altered: [string, (v: VerdictRecord) => VerdictRecord][] = [
    ["its content", (v) => ({ ...v, recordedAt: v.recordedAt + 1 })],
    ["its work item", (v) => rehash({ ...v, workItem: "acme/app#8" })],
    ["its org", (v) => rehash({ ...v, org: "other" })],
    ["its author run", (v) => rehash({ ...v, authorRunId: "ws_other" as never })],
  ];
  for (const [name, change] of altered)
    test(`goes to a person, and is logged, when ${name} does not match`, async () => {
      const r = await ready();
      stored(r, (records) => records.map(change));
      const log = console.error;
      const lines: unknown[][] = [];
      console.error = (...args: unknown[]) => void lines.push(args);
      try {
        await r.tick();
      } finally {
        console.error = log;
      }
      expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("does not match") });
      expect([r.merged(), lines.some((l) => l[0] === "wboard verdict gate:")]).toEqual([[], true]);
    });

  test("another pull request's records do not stand in the way", async () => {
    const r = await ready();
    stored(r, (records) => [...records, ...records.map((v) => ({ ...v, id: "vrd_x" as never, pullRequest: "p2" }))]);
    await r.tick();
    expect(r.merged()).toEqual([HEAD_SHA]);
  });

  test("two records of the pull request that neither supersedes go to a person", async () => {
    const r = await ready();
    const other = (v: VerdictRecord) => ({ ...v, id: "vrd_x" as never, verifier: { ...v.verifier, runId: null } });
    stored(r, (records) => [...records, ...records.map(other)]);
    await r.tick();
    expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("superseded") });
  });

  test("goes to a person when the writer's run is unknown", async () => {
    const r = await ready();
    atGate(r, () => undefined);
    await r.tick();
    expect(r.action()).toMatchObject({ outcome: "human", reason: "the run that wrote the pull request is unknown" });
  });
});

describe("the gate waits, or says why not (#326)", () => {
  test("claims nothing while the first read cannot be kept", async () => {
    const r = await ready();
    const update = r.deps.internal.update;
    r.deps.internal.update = (id, change) =>
      change.recording ? Promise.reject(new Error("down")) : update(id, change);
    const log = console.error;
    console.error = () => {};
    try {
      await r.tick();
    } finally {
      console.error = log;
    }
    expect([r.action(), r.merged()]).toEqual([undefined, []]);
  });

  test("claims nothing while the review cannot be read back", async () => {
    const r = await ready();
    const id = r.reviewers()[0]!.id;
    const get = r.deps.internal.get;
    r.deps.internal.get = async (run) => (run === id ? undefined : get(run));
    await r.tick();
    expect(r.action()).toBeUndefined();
  });

  test("never merges without the base branch's tip", async () => {
    const r = await ready();
    r.gh.options.branch = { commit: {} };
    const log = console.error;
    console.error = () => {};
    try {
      await r.tick();
      expect(r.action()).toBeUndefined();
      await r.tick(CI_WAIT_MS + 1);
    } finally {
      console.error = log;
    }
    expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("no tip") });
    expect(r.merged()).toEqual([]);
  });

  test("does not merge a pull request closed while it was read", async () => {
    const r = await ready();
    r.gh.options.during = { files: () => void (r.gh.options.pull = { state: "closed" }) };
    await r.tick();
    expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("not open") });
    expect(r.merged()).toEqual([]);
  });

  test("gives the true reason for a passed review with a minor note in the last round", async () => {
    const r = await reviewed({}, { policy: { ...MERGING, maxRounds: 1 }, ...CREDENTIALS });
    r.say("fake_2", "merge", "", 50, { blocking: 0, minor: 1, nit: 0, items: [] });
    await syncOrg(r.deps);
    expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("notes above nit") });
  });
});

describe("CI of the reviewed commit after a rebase (#326)", () => {
  const rebased = async (reviewedCommit: NonNullable<FakeGitHubOptions["commitRuns"]>[string]) => {
    const r = await ready();
    Object.assign(r.gh.options, { pull: AT_NEW_HEAD, commitRuns: { [HEAD_SHA]: reviewedCommit } });
    await r.tick();
    return r;
  };

  for (const [name, first] of [
    ["GitHub fails", 502],
    ["it still runs", RUNNING],
    ["it was cancelled", CANCELLED],
  ] as const)
    test(`waits while ${name}, then merges once it reads green`, async () => {
      const r = await rebased(typeof first === "number" ? first : [...first]);
      expect([r.action(), r.merged()]).toEqual([undefined, []]);
      // A cancelled run is a wait the gate records, so its verdict is saved already (#140).
      expect(r.records()).toHaveLength(first === CANCELLED ? 1 : 0);
      r.gh.options.commitRuns = {};
      await r.tick(1_000);
      expect(r.merged()).toEqual([NEW_HEAD]);
    });

  test("goes to a person past the window, naming the commit", async () => {
    for (const after of [502, CANCELLED, 404]) {
      const r = await rebased(after);
      await r.tick(CI_WAIT_MS + 1);
      expect(r.action()).toMatchObject({
        outcome: "human",
        reason: expect.stringContaining(`reviewed commit ${HEAD_SHA.slice(0, 7)}`),
      });
      expect(r.merged()).toEqual([]);
    }
  });
});

describe("what settles a patch (#314, #326)", () => {
  const settled = (runId: string, over: Parameters<typeof scope>[0] = {}) =>
    scope({ endRef: HEAD_SHA, patchIdentity: identityOf(), ...over });
  const cases: [string, (runId: string) => ReturnType<typeof scope>[]][] = [
    ["a scope that is not ready", (id) => [settled(id, { status: "error", failure: "diff_incomplete" })]],
    ["a seal of two scopes", (id) => [settled(id), settled(id, { repository: "o/other" })]],
  ];
  for (const [name, scopes] of cases)
    test(`${name} goes to a person`, async () => {
      const r = await ready();
      const id = r.writer.id;
      r.seals[id] = [seal({ id: "seal_w", runId: id, scopes: scopes(id) })];
      await r.tick();
      expect(r.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("evidence_unsettled") });
    });

  test("a waiver excuses a scope that is not ready, although its patch matches", async () => {
    const r = await ready();
    const id = r.writer.id;
    const failed = settled(id, { status: "error", failure: "diff_incomplete" });
    r.seals[id] = [seal({ id: "seal_w", runId: id, scopes: [failed] })];
    r.deps.internal.waiversFor = async () => [waiverAt(id, r.now.at, "seal_w")];
    await r.tick();
    expect(r.merged()).toEqual([HEAD_SHA]);
    expect(r.action()?.waiverId).toStartWith("waiver_");
  });

  test("a waiver beside a settled seal is not named by the merge", async () => {
    const r = await ready();
    const id = r.writer.id;
    r.seals[id] = [seal({ id: "seal_w", runId: id, scopes: [settled(id)] })];
    r.deps.internal.waiversFor = async () => [waiverAt(id, r.now.at, "seal_w")];
    await r.tick();
    expect(r.merged()).toEqual([HEAD_SHA]);
    expect(r.action()?.waiverId).toBeUndefined();
  });
});
