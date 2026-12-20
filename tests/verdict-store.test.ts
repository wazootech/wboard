import { Glob } from "bun";
import { expect, test } from "bun:test";
import type { ReadEvent } from "@/core/log/types.ts";
import { verdictContentHash } from "@/core/verdict/hash.ts";
import type { VerdictId } from "@/core/verdict/ids.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { validateVerdict } from "@/core/verdict/validate.ts";
import { EventLog } from "@/worker/event-log.ts";
import { createSealTables, saveSeal } from "@/worker/seal-rows.ts";
import { VerdictEvents } from "@/worker/verdict-events.ts";
import { handleVerdicts } from "@/worker/verdict-route.ts";
import { VerdictStore } from "@/worker/verdict-store.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";
import { CONTEXT, record } from "./verdict-fixture.ts";

function world() {
  const sql = memorySql();
  const log = new EventLog(
    sql,
    () => "wazootech",
    () => 1000,
  );
  const store = new VerdictStore(sql, new VerdictEvents(log));
  const events = (): ReadEvent[] => log.range(0, 1000).map((e) => ({ ...e, sensitive: null }));
  const kinds = () => events().map((e) => e.kind);
  return { sql, log, store, events, kinds };
}

/** rec builds a record whose id is `vrd_` and its content hash; `n` only varies recordedAt. */
const rec = (n: number, over: Partial<VerdictRecord> = {}): VerdictRecord => {
  const r = record({ recordedAt: n, ...over });
  return { ...r, id: `vrd_${verdictContentHash(r)}` as VerdictId };
};
const PR = "wazootech/wboard#9";
const WI = "wazootech/wboard#1";
const chain = (over: Partial<VerdictRecord> = {}) => ({ pullRequest: PR, ...over });

test("a first record that supersedes an unknown verdict, or one of another pull request, is refused (#417)", () => {
  const { store } = world();
  const unknown = rec(1, chain({ supersedes: `vrd_${"0".repeat(64)}` as VerdictId }));
  expect(() => store.append(unknown, CONTEXT)).toThrow("supersedes an unknown verdict");
  const other = store.append(rec(2, { pullRequest: "wazootech/wboard#8" }), CONTEXT);
  const crossed = rec(3, chain({ supersedes: other.id }));
  expect(() => store.append(crossed, CONTEXT)).toThrow("supersedes a verdict of another pull request");
});

test("a full record reads back equal, and a rebuild from reordered events keeps the replacement (#417)", () => {
  const { store, events } = world();
  const full = rec(1, {
    status: "pass_with_notes",
    findings: [{ severity: "nit", path: "a.ts", line: 4, textHash: "f".repeat(64) }],
    findingTotals: { blocking: 0, minor: 0, nit: 1 },
    checks: [{ name: "ci", status: "holds" }],
    evidence: [
      {
        kind: "review",
        pointer: "ws_rev",
        grade: 2,
        stoppedAt: "read the diff",
        checks: ["ci"],
        negativeControl: { mutation: "m", observedFailure: "f" },
      },
    ],
    requirement: { minGrade: 2, coverage: { paths: ["a.ts"] }, negativeControlFor: ["ci"] },
  });
  expect(store.append(full, CONTEXT)).toEqual(full);
  expect(store.get(full.id)).toEqual(full);
  const next = rec(2, { supersedes: full.id });
  store.append(next, CONTEXT);
  const rebuilt = store.rebuild([...events()].reverse());
  expect(rebuilt[WI]?.id).toBe(next.id);
});

test("append writes a row and its event, and reads back", () => {
  const { store, events } = world();
  const a = store.append(rec(1), CONTEXT);
  expect(store.get(a.id)?.status).toBe("pass");
  expect(store.forWorkItem(WI)).toHaveLength(1);
  const [event] = events();
  expect(event.kind).toBe("verdict_recorded");
  expect(event.subject.verdict_id).toBe(a.id);
  expect(event.detail.status).toBe("pass");
  expect(event.detail.grade).toBe(2);
  expect(event.actor).toEqual({ kind: "system", profile_id: null, agent_profile_id: null });
});

test("a carry supersedes the old verdict, and the chain reads both ways", () => {
  const { store, events, kinds } = world();
  const a = store.append(rec(1, chain()), CONTEXT);
  const carry = { fromVerdict: a.id, oldHead: "h", newHead: "h2", oldBase: "b", newBase: "b2" };
  const b = store.append(rec(2, chain({ supersedes: a.id, carry, headSha: "h2", baseSha: "b2" })), CONTEXT);
  expect(kinds()).toEqual(["verdict_recorded", "verdict_recorded", "verdict_superseded"]);
  const [first, second, superseded] = events();
  expect(second.detail.new_head).toBe("h2");
  expect(superseded.subject.verdict_id).toBe(a.id);
  expect(superseded.subject.supersedes_seq).toBe(first.seq);
  expect(superseded.terminal_code).toBe("superseded");
  expect(superseded.detail.superseded_by).toBe(b.id);
  expect(store.supersededBy(a.id)?.id).toBe(b.id);
  expect(store.supersededBy(b.id)).toBeUndefined();
  expect(store.latest(WI, PR)?.id).toBe(b.id);
});

test("a carry must come from the verdict it supersedes", () => {
  const { store } = world();
  const a = store.append(rec(1, chain()), CONTEXT);
  const carry = { fromVerdict: a.id, oldHead: "h", newHead: "h2", oldBase: "b", newBase: "b2" };
  const wrong = { ...carry, fromVerdict: "vrd_x" as VerdictId };
  expect(() => store.append(rec(2, chain({ supersedes: a.id, carry: wrong })), CONTEXT)).toThrow("carry");
  expect(() => store.append(rec(3, chain({ carry })), CONTEXT)).toThrow();
});

test("a carry is refused unless it is a faithful receipt", () => {
  const { store, kinds } = world();
  const a = store.append(rec(1, chain()), CONTEXT);
  const ok = { fromVerdict: a.id, oldHead: "h", newHead: "h2", oldBase: "b", newBase: "b2" };
  const next = { supersedes: a.id, headSha: "h2", baseSha: "b2" };
  const bad: Partial<VerdictRecord>[] = [
    { carry: { ...ok, oldHead: "other" } },
    { carry: { ...ok, oldBase: "other" } },
    { carry: { ...ok, newHead: "other" } },
    { carry: { ...ok, newBase: "other" } },
    { patchIdentity: "wbdiff-v1:sha256:different" },
    { status: "pass_with_notes" },
    { findingTotals: { blocking: 0, minor: 1, nit: 0 } },
    { verifier: { ...a.verifier, family: "gpt" } },
  ];
  for (const over of bad) {
    const r = rec(2, chain({ ...next, carry: ok, ...over }));
    expect(() => store.append(r, CONTEXT)).toThrow();
  }
  expect(kinds()).toHaveLength(1);
  store.append(rec(3, chain({ ...next, carry: ok })), CONTEXT);
});

test("prose in a declared field is refused with no row and no event", () => {
  const { store, kinds } = world();
  const PROSE = "the reviewer says this code leaks secrets";
  const req = { minGrade: 2 as const, coverage: "every_changed_path" as const, negativeControlFor: [] };
  const cases: Partial<VerdictRecord>[] = [
    { status: "inconclusive", inconclusiveReason: PROSE as never },
    { evidence: [{ ...record().evidence[0], kind: PROSE as never }] },
    { requirement: { ...req, negativeControlFor: [PROSE] } },
    { checkpointId: PROSE },
    { authorRunId: PROSE as never },
    { headSha: PROSE },
    { baseSha: PROSE },
    { patchIdentity: PROSE },
  ];
  for (const over of cases) expect(() => store.append(rec(1, over), CONTEXT)).toThrow("refused");
  expect(kinds()).toHaveLength(0);
});

test("refusals: superseded twice, unknown, another pull request, a second root, a wrong id", () => {
  const { store, kinds } = world();
  const a = store.append(rec(1, chain()), CONTEXT);
  store.append(rec(2, chain({ supersedes: a.id })), CONTEXT);
  const before = kinds().length;
  expect(() => store.append(rec(3, chain({ supersedes: a.id })), CONTEXT)).toThrow("supersede it");
  expect(() => store.append(rec(4, chain({ supersedes: "vrd_99" as VerdictId })), CONTEXT)).toThrow("supersede it");
  expect(() => store.append(rec(5, chain()), CONTEXT)).toThrow("already have a verdict");
  expect(() => store.append(rec(6, chain({ supersedes: a.id, pullRequest: "x/y#1" })), CONTEXT)).toThrow();
  expect(() => store.append({ ...rec(7), id: "vrd_prose" as VerdictId }, CONTEXT)).toThrow("content hash");
  expect(kinds()).toHaveLength(before);
});

test("a validation refusal writes nothing", () => {
  const { store, kinds } = world();
  expect(() => store.append(rec(1, { status: "inconclusive" }), CONTEXT)).toThrow("inconclusive_without_reason");
  expect(store.forWorkItem(WI)).toEqual([]);
  expect(kinds()).toEqual([]);
});

test("a failed event append rolls the row back", () => {
  const { sql, log } = world();
  class Failing extends VerdictEvents {
    override recorded(): void {
      throw new Error("append failed");
    }
  }
  const store = new VerdictStore(sql, new Failing(log));
  const r = rec(1);
  expect(() => store.append(r, CONTEXT)).toThrow("append failed");
  expect(store.get(r.id)).toBeUndefined();
  expect(() => store.append({ ...rec(2), org: "other" }, CONTEXT)).toThrow("org");
});

test("a minGrade that is not a whole number from 1 to 5 is refused", () => {
  for (const minGrade of [0, 6, 2.5, Number.NaN]) {
    const r = record({ requirement: { ...record().requirement, minGrade } as VerdictRecord["requirement"] });
    expect(validateVerdict(r, CONTEXT)).toBe("malformed");
  }
});

test("the table refuses update, delete and replace, and no source does either", async () => {
  const { store, sql } = world();
  const a = store.append(rec(1), CONTEXT);
  expect(() => sql.exec("UPDATE verdicts SET work_item = 'x'")).toThrow("append-only");
  expect(() => sql.exec("DELETE FROM verdicts")).toThrow("append-only");
  const replace = `INSERT OR REPLACE INTO verdicts (id, content_hash, work_item, pull_request, recorded_at, detail)
    VALUES (?, 'h', 'w', '', 1, '{}')`;
  expect(() => sql.exec(replace, a.id)).toThrow("append-only");
  for await (const path of new Glob("src/**/*.ts").scan(".")) {
    const text = await Bun.file(path).text();
    expect(text).not.toMatch(/UPDATE verdicts|DELETE FROM verdicts|REPLACE INTO verdicts/i);
  }
});

test("holds counts only holds", () => {
  const { store } = world();
  const checks = [
    { name: "ci", status: "holds" as const },
    { name: "live", status: "not_checked" as const },
  ];
  expect(store.holds(rec(1, { checks }))).toBe(1);
});

test("provisional follows the named seal's own scopes", () => {
  const { store, sql } = world();
  expect(store.provisional(rec(1, { checkpointId: "seal_a" }))).toBe(true);
  createSealTables(sql, 1);
  const bad = scope({ status: "error", failure: "diff_incomplete" });
  saveSeal(sql, seal({ id: "seal_a", contentHash: "a", scopes: [bad] }));
  saveSeal(sql, seal({ id: "seal_b", contentHash: "b", supersedesSealId: "seal_a" }));
  expect(store.provisional(rec(1))).toBe(true);
  expect(store.provisional(rec(1, { checkpointId: "seal_missing" }))).toBe(true);
  expect(store.provisional(rec(1, { checkpointId: "seal_a" }))).toBe(true);
  expect(store.provisional(rec(1, { checkpointId: "seal_b" }))).toBe(false);
});

test("rebuild equals the live current verdict for one, a carried, and an iterate-then-pass chain", () => {
  const { store, events } = world();
  const item = (n: number) => `wazootech/wboard#${n}`;
  store.append(rec(1, { workItem: item(1) }), CONTEXT);
  const two = store.append(rec(2, { workItem: item(2) }), CONTEXT);
  const carry = { fromVerdict: two.id, oldHead: "h", newHead: "h2", oldBase: "b", newBase: "b" };
  const carried = store.append(rec(3, { workItem: item(2), supersedes: two.id, headSha: "h2", carry }), CONTEXT);
  const failing = { status: "fail" as const, findingTotals: { blocking: 1, minor: 0, nit: 0 } };
  const four = store.append(rec(4, { workItem: item(3), ...failing }), CONTEXT);
  const five = store.append(rec(5, { workItem: item(3), supersedes: four.id }), CONTEXT);
  const rebuilt = store.rebuild(events());
  for (const n of [1, 2, 3]) expect(String(rebuilt[item(n)]?.id)).toBe(String(store.latest(item(n))?.id));
  expect(rebuilt[item(2)]?.id).toBe(carried.id);
  expect(rebuilt[item(3)]?.id).toBe(five.id);
});

test("rebuild keeps the last recorded verdict of a work item with two pull requests", () => {
  const { store, events } = world();
  store.append(rec(1, chain()), CONTEXT);
  const b = store.append(rec(2, { pullRequest: "wazootech/wboard#10" }), CONTEXT);
  expect(store.rebuild(events())[WI]?.id).toBe(b.id);
});

test("no event or row holds finding text, a path, or a body, even in stray fields", () => {
  const { store, events, sql } = world();
  const SENTINEL = "SENTINEL-finding-text";
  const findings = [{ severity: "minor" as const, path: "src/ok.ts", line: 3, text: SENTINEL }];
  const r = rec(1, { findings, findingTotals: { blocking: 0, minor: 1, nit: 0 }, summary: SENTINEL } as never);
  store.append(r, CONTEXT);
  const rows = JSON.stringify(sql.exec("SELECT detail FROM verdicts").toArray());
  expect(rows).not.toContain(SENTINEL);
  expect(JSON.stringify(events())).not.toContain(SENTINEL);
  expect(JSON.stringify(events())).not.toContain("src/ok.ts");
});

test("the route appends, reads, and answers a refusal with 409", async () => {
  const { store, log } = world();
  const call = (path: string, init?: RequestInit) =>
    handleVerdicts(new Request(`https://x/internal/verdicts/${path}`, init), store, log);
  const post = (r: VerdictRecord) =>
    call("", { method: "POST", body: JSON.stringify({ record: r, context: CONTEXT }) });
  const a = rec(1, chain());
  expect((await post(a)).status).toBe(200);
  expect((await post(rec(2, chain()))).status).toBe(409);
  expect(((await (await call(`?work=${encodeURIComponent(WI)}`)).json()) as unknown[]).length).toBe(1);
  expect(((await (await call(a.id)).json()) as VerdictRecord).id).toBe(a.id);
  expect(Object.keys((await (await call("?rebuild")).json()) as object)).toEqual([WI]);
  expect((await call("", { method: "PUT" })).status).toBe(405);
});
