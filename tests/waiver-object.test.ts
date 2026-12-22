import { describe, expect, setSystemTime, test } from "bun:test";
import { MAX_WAIVER_MS } from "@/core/seal/waiver.ts";
import { SEEDED } from "./fixtures/memory-sql.ts";
import { seal, scope } from "./fixtures/seal-fixtures.ts";
import { echo, failedScope, waiverWorld } from "./fixtures/waiver-world.ts";

describe("inside the object", () => {
  const settledSeal = (runId: string) =>
    seal({
      id: "seal_2",
      contentHash: "y",
      runId,
      supersedesSealId: "seal_1",
      capturedAt: Date.now() + 1000,
      scopes: [scope({ repository: "acme/app", endRef: "a".repeat(40) })],
    });

  test("a seal that supersedes just before signing refuses the write", async () => {
    const w = await waiverWorld();
    const shown = await w.send("settlement-waiver");
    w.gh.onPermission = () => {
      w.gh.onPermission = undefined;
      w.supersede(settledSeal(w.record.id));
    };
    const got = await w.send("waive-settlement", { body: echo(shown.body) });
    expect(got.status).toBe(409);
    expect(got.body.error).toContain("evidence changed");
    expect(w.rows()).toEqual([]);
    expect(w.events()).toEqual([]);
  });

  test("other scopes, settled evidence, and a missing seal are refused", async () => {
    const w = await waiverWorld();
    expect((await w.sign({ scopes: ["acme/other"] })).status).toBe(409);
    expect((await w.sign({ sealId: null })).status).toBe(409);
    const settled = await waiverWorld({ seals: (runId) => [settledSeal(runId)] });
    expect((await settled.sign({ sealId: "seal_2" })).body.error).toContain("evidence changed");
    const unsealed = await waiverWorld({ seals: () => [] });
    expect((await unsealed.sign({ sealId: null })).body.error).toContain("evidence changed");
    // Settled, then stale at the live head: the scopes match, and only the settlement state refuses.
    const stale = [scope({ repository: "acme/app", endRef: "e".repeat(40) })];
    const moved = await waiverWorld({ seals: (runId) => [seal({ runId, scopes: stale })] });
    expect((await moved.sign()).body.error).toContain("evidence changed");
    expect([w, settled, unsealed, moved].flatMap((x) => x.rows())).toEqual([]);
  });

  test("two POSTs at once make one waiver and one event, and a new patch makes another", async () => {
    const w = await waiverWorld();
    const body = echo((await w.send("settlement-waiver")).body);
    const [a, b] = await Promise.all([w.send("waive-settlement", { body }), w.send("waive-settlement", { body })]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.waiverId).toBe(b.body.waiverId);
    expect([w.rows().length, w.events().length]).toEqual([1, 1]);
    w.gh.line = "two";
    expect((await w.send("waive-settlement")).body.waiverId).not.toBe(a.body.waiverId);
    expect(w.rows()).toHaveLength(2);
  });

  test("an expired waiver is not handed back", async () => {
    const w = await waiverWorld();
    const first = await w.sign();
    expect((await w.sign()).body.id).toBe(first.body.id);
    setSystemTime(new Date(Date.now() + MAX_WAIVER_MS + 1000));
    try {
      expect((await w.sign()).body.id).not.toBe(first.body.id);
    } finally {
      setSystemTime();
    }
  });

  test("another signer's waiver is never handed back", async () => {
    const w = await waiverWorld();
    w.kv.set("github-profile:7", "prof_00000000-0000-4000-8000-000000000007");
    w.kv.set("profile:prof_00000000-0000-4000-8000-000000000007", {});
    const first = await w.sign();
    const other = await w.sign({ userId: 7 });
    expect(other.status).toBe(200);
    expect(other.body.id).not.toBe(first.body.id);
    expect(other.body.waivedBy).not.toBe(first.body.waivedBy);
  });

  test("a waiver of an earlier seal is not handed back for a later one", async () => {
    const w = await waiverWorld();
    const first = await w.sign();
    const later = { id: "seal_2", contentHash: "y", supersedesSealId: "seal_1", capturedAt: Date.now() + 1000 };
    w.supersede(seal({ ...later, runId: w.record.id, scopes: [failedScope()] }));
    const next = await w.sign({ sealId: "seal_2" });
    expect(next.status).toBe(200);
    expect(next.body.id).not.toBe(first.body.id);
  });

  test("an existing waiver is not handed back once the evidence changed", async () => {
    const w = await waiverWorld();
    expect((await w.sign()).status).toBe(200);
    w.supersede(settledSeal(w.record.id));
    const again = await w.sign();
    expect(again.status).toBe(409);
    expect(again.body.error).toContain("evidence changed");
  });

  test("a repeat with another category or reason is a 409 that says until when", async () => {
    const w = await waiverWorld();
    const first = await w.sign();
    const until = new Date(first.body.expiresAt).toISOString();
    for (const over of [{ why: "another" }, { reasonCategory: "verified_out_of_band" as const }]) {
      const got = await w.sign(over);
      expect(got.status).toBe(409);
      expect(got.body.error).toBe(
        `waiver refused: the evidence is already waived until ${until}; nothing new was signed`,
      );
    }
    expect((await w.sign()).body.id).toBe(first.body.id);
    expect(w.rows()).toHaveLength(1);
  });

  test("the signer needs a profile record, not only an account link", async () => {
    const w = await waiverWorld();
    w.kv.delete(`profile:${String(w.kv.get("github-profile:42"))}`);
    const got = await w.sign();
    expect(got).toMatchObject({ status: 409, body: { error: "waiver refused: no person profile signs it" } });
    expect(w.rows()).toEqual([]);
  });

  test("it supersedes the run's latest settlement event", async () => {
    const w = await waiverWorld({ seals: () => [] });
    await w.capture(seal({ runId: w.record.id, org: "acme", delegationId: SEEDED, scopes: [failedScope()] }));
    expect((await w.send("waive-settlement")).status).toBe(200);
    const event = w.sql.exec("SELECT seq FROM events WHERE kind = 'checkpoint_settlement_recorded'").toArray();
    expect(Number(event[0]?.seq)).toBeGreaterThan(0);
    expect(w.rows()[0]!.supersedes).toBe(Number(event[0]?.seq));
  });

  test("each waiver salts its reason afresh", async () => {
    const one = await (await waiverWorld()).sign();
    const two = await (await waiverWorld()).sign();
    expect(one.body.whySalt).toMatch(/^[0-9a-f]{32}$/);
    expect(one.body.whySalt).not.toBe(two.body.whySalt);
  });
});
