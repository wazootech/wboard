import { describe, expect, test } from "bun:test";
import { PRESETS } from "@/core/delegation/bits.ts";
import { DETAIL_KEYS } from "@/core/log/schema.ts";
import type { DelegationId, DelegationTerms } from "@/core/delegation/types.ts";
import type { RunRecord } from "@/core/run.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { openRuns } from "@/worker/delegation-guard.ts";
import { reviewEvents } from "@/worker/review-events.ts";
import { ACT_STALE_MS } from "@/worker/review-followup.ts";
import { quietLog } from "@/worker/run-log.ts";
import { RunStore } from "@/worker/runs.ts";
import { ADA, signedDelegation } from "./fixtures/delegation-fixture.ts";
import { reviewed } from "./fixtures/review-acting.ts";
import { TASK } from "./fixtures/review-world.ts";

type World = Awaited<ReturnType<typeof reviewed>>;

const bits = (value: typeof PRESETS.supervised): Partial<DelegationTerms> => ({
  bits: { value: { ...value }, layer: "one-run" },
});

/** synced ends the review with MERGE after `change`, and syncs once. */
async function synced(change: (r: World) => unknown = () => {}) {
  const r = await reviewed();
  await change(r);
  r.say("fake_2", "merge");
  await syncOrg(r.deps);
  return r;
}

const refusedAs = (r: World, mergeRefused: string, round = 1) => {
  expect(r.action(round)).toMatchObject({ stage: "done", outcome: "human", mergeRefused });
  expect(r.merges()).toEqual([]);
};

const retract = (r: World) => r.delegations.retract(r.delegation, ADA, "stop");

/** beforeClaim runs `change` after the gate's reads and before its claim is stored. */
function beforeClaim(r: World, change: () => void) {
  const update = r.deps.internal.update;
  r.deps.internal.update = (id, patch) => {
    if (patch.act?.stage === "acting") change();
    return update(id, patch);
  };
}

describe("a merge needs the writer's delegation to grant it (#438)", () => {
  test("with the merge bit it merges; the gate's decision names no refusal", async () => {
    const r = await synced();
    expect(r.merges()).toHaveLength(1);
    expect(r.action()?.mergeRefused).toBeUndefined();
  });

  const cases: [string, string, (r: World) => unknown][] = [
    ["without the merge bit, as every Start grants today", "no_merge", (r) => r.grant(bits(PRESETS.supervised))],
    ["retracted", "retracted", retract],
    ["expired", "expired", (r) => (r.now.at += 2 * 60 * 60_000)],
    ["superseded", "superseded", (r) => supersede(r)],
    ["parked", "not_granted", (r) => r.delegations.park(r.delegation, "ceiling")],
    [
      "narrowed, even with the merge bit kept",
      "narrowed",
      (r) => r.delegations.narrow(r.delegation, { term: "budgetCeilingCents", to: 100, by: ADA as never }),
    ],
    ["without a definition stamp", "definition", (r) => r.grant({ definitionHash: null })],
    ["of another definition", "definition", (r) => r.grant({ definitionHash: "def-2" })],
    ["for another work item", "other_work_item", (r) => r.grant({ workItem: "acme/app#8" })],
    ["for another repository", "other_work_item", (r) => r.grant({ repo: "acme/other" })],
    ["missing", "no_delegation", (r) => r.sql.exec("DELETE FROM delegations")],
    [
      "not named by a legacy writer",
      "no_delegation",
      (r) => r.sql.exec("UPDATE sessions SET detail = json_remove(detail, '$.delegation') WHERE id = ?", r.writer.id),
    ],
    ["unreadable", "unreadable", (r) => r.sql.exec("UPDATE delegations SET detail = '{'")],
    [
      "widened after it was signed",
      "unreadable",
      (r) => r.sql.exec("UPDATE delegations SET detail = json_set(detail, '$.granted.repo', 'acme/x')"),
    ],
  ];
  for (const [name, code, change] of cases)
    test(`one ${name} goes to a person`, async () => {
      refusedAs(await synced(change), code);
    });

  test("the reason and its code reach the card and gate_decided", async () => {
    const r = await synced((w) => w.grant(bits(PRESETS.supervised)));
    expect(r.action()?.reason).toBe("the writer's delegation does not grant merge");
    expect(r.store.reviews()[TASK]?.status).toBe("needs-you");
    const after = r.reviewers()[0]!;
    const before = { ...after, review: { ...after.review!, action: undefined } };
    const decided = reviewEvents(before, after).find((event) => event.kind === "gate_decided");
    const detail = { outcome: "human", merge_refused: "no_merge" };
    expect(decided?.over).toMatchObject({ detail, failure_reason: "merge_gate_blocked" });
    expect(DETAIL_KEYS.gate_decided).toContain("merge_refused");
  });

  test("a retraction between the gate's read and the claim stops the merge", async () => {
    const r = await synced((w) => beforeClaim(w, () => retract(w)));
    refusedAs(r, "retracted");
  });

  test("two syncs at once after a retraction merge nothing, and both leave one decision", async () => {
    const r = await reviewed();
    beforeClaim(r, () => r.delegations.get(r.delegation)?.status === "granted" && retract(r));
    r.say("fake_2", "merge");
    await Promise.all([syncOrg(r.deps), syncOrg(r.deps)]);
    refusedAs(r, "retracted");
  });
});

describe("a fixer's push is judged by the delegation its run carries (#438)", () => {
  /** fixed has a review ask for changes and its fixer push, so round 2 reviews the fixer's run. */
  async function fixed(r: World) {
    r.say("fake_2", "iterate", "x must be 2");
    await syncOrg(r.deps);
    r.done("fake_3");
    await syncOrg(r.deps);
    return r;
  }

  test("a delegation without merge still starts the fixer, and only the merge goes to a person", async () => {
    const r = await reviewed();
    r.grant(bits(PRESETS.supervised));
    await fixed(r);
    expect(r.fixers()).toHaveLength(1);
    r.say("fake_4", "merge");
    await syncOrg(r.deps);
    refusedAs(r, "no_merge", 2);
  });

  test("the fixer's run shares the writer's delegation, so it merges until that one is retracted", async () => {
    const merging = await fixed(await reviewed());
    expect(merging.fixers()[0]?.delegation).toBe(merging.writer.delegation);
    expect(merging.reviewers().find((s) => s.review?.round === 2)?.review?.writer).toBe(merging.fixers()[0]!.id);
    merging.say("fake_4", "merge");
    await syncOrg(merging.deps);
    expect(merging.merges()).toHaveLength(1);
    const stopped = await fixed(await reviewed());
    retract(stopped);
    stopped.say("fake_4", "merge");
    await syncOrg(stopped.deps);
    refusedAs(stopped, "retracted", 2);
  });
});

test("the registry the Durable Object opens checks merge claims against its delegations (#438)", async () => {
  const r = await reviewed();
  const store = openRuns({ sql: r.sql }, quietLog, () => r.delegations);
  const reviewer = r.reviewers()[0] as RunRecord;
  retract(r);
  const act = { stage: "acting" as const, claim: "c", outcome: "merge" as const, reason: "ok", at: r.now.at };
  expect(store.update(reviewer.id, { act })?.review?.action).toMatchObject({ outcome: "human" });
});

describe("guards behind a refusal (#438)", () => {
  const editWriter = (r: World, path: string, value: string) =>
    r.sql.exec("UPDATE sessions SET detail = json_set(detail, ?, ?) WHERE id = ?", path, value, r.writer.id);
  const atClaim: [string, string, (r: World) => unknown][] = [
    ["whose writer's run is gone", "no_writer", (r) => r.sql.exec("DELETE FROM sessions WHERE id = ?", r.writer.id)],
    ["whose writer ran another work item", "other_work_item", (r) => editWriter(r, "$.task", "acme/app#8")],
  ];
  for (const [name, code, change] of atClaim)
    test(`a claim ${name} goes to a person`, async () => {
      refusedAs(await synced((w) => beforeClaim(w, () => change(w))), code);
    });

  const act = (at: number) => ({ stage: "acting" as const, claim: "c", outcome: "merge" as const, reason: "ok", at });
  const registries: [string, (r: World) => RunStore][] = [
    ["not wired to delegations", (r) => new RunStore(r.sql)],
    [
      "whose check throws",
      (r) =>
        new RunStore(r.sql, undefined, undefined, undefined, () => {
          throw new Error("storage");
        }),
    ],
  ];
  for (const [name, open] of registries)
    test(`a registry ${name} refuses a merge claim`, async () => {
      const r = await reviewed();
      const stored = open(r).update(r.reviewers()[0]!.id, { act: act(r.now.at) })?.review?.action;
      expect(stored).toMatchObject({ outcome: "human", mergeRefused: "unreadable" });
    });

  test("a sync that dies after a refused claim leaves the refusal's reason", async () => {
    const r = await reviewed();
    retract(r);
    const update = r.deps.internal.update;
    r.deps.internal.update = async (id, patch) => {
      const stored = await update(id, patch);
      if (patch.act?.stage === "acting") throw new Error("the sync died");
      return stored;
    };
    r.say("fake_2", "merge");
    await syncOrg(r.deps);
    expect(r.action()?.stage).toBe("acting");
    r.deps.internal.update = update;
    r.now.at += ACT_STALE_MS + 1;
    await syncOrg(r.deps);
    const reason = "the writer's delegation was retracted";
    expect(r.action()).toMatchObject({ stage: "done", outcome: "human", reason });
    expect(r.merges()).toEqual([]);
  });
});

/** supersede grants new terms in the place of the world's delegation. */
function supersede(r: World) {
  const next = signedDelegation("s", "acme", "dlg_next" as DelegationId, TASK, r.now.at);
  r.delegations.grant({ ...next, supersedes: r.delegation }, ADA);
}
