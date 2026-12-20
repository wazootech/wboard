import { Glob } from "bun";
import { expect, test } from "bun:test";
import type { ReadEvent } from "@/core/log/types.ts";
import type { VerdictId } from "@/core/verdict/ids.ts";
import { validateVerdict } from "@/core/verdict/validate.ts";
import { EventLog } from "@/worker/event-log.ts";
import { VerdictEvents } from "@/worker/verdict-events.ts";
import { VerdictStore } from "@/worker/verdict-store.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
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

const rec = (n: number, over = {}) => record({ id: `vrd_${n}` as VerdictId, recordedAt: n, ...over });
const chain = (over = {}) => ({ pullRequest: "wazootech/wboard#9", ...over });

test("append writes a row and its event, and reads back", () => {
  const { store, events } = world();
  store.append(rec(1), CONTEXT);
  expect(store.get("vrd_1")?.status).toBe("pass");
  expect(store.forWorkItem("wazootech/wboard#1")).toHaveLength(1);
  const [event] = events();
  expect(event.kind).toBe("verdict_recorded");
  expect(event.subject.verdict_id).toBe("vrd_1");
  expect(event.detail.status).toBe("pass");
  expect(event.detail.grade).toBe(2);
  expect(event.actor).toEqual({ kind: "system", profile_id: null, agent_profile_id: null });
});

test("a carry supersedes the old verdict, and the chain reads both ways", () => {
  const { store, events, kinds } = world();
  store.append(rec(1, chain()), CONTEXT);
  const carry = { fromVerdict: "vrd_1" as VerdictId, oldHead: "h", newHead: "h2", oldBase: "b", newBase: "b2" };
  store.append(rec(2, chain({ supersedes: "vrd_1", carry, headSha: "h2" })), CONTEXT);
  expect(kinds()).toEqual(["verdict_recorded", "verdict_recorded", "verdict_superseded"]);
  const [first, second, superseded] = events();
  expect(second.detail.new_head).toBe("h2");
  expect(superseded.subject.verdict_id).toBe("vrd_1");
  expect(superseded.subject.supersedes_seq).toBe(first.seq);
  expect(superseded.terminal_code).toBe("superseded");
  expect(superseded.detail.superseded_by).toBe("vrd_2");
  expect(store.supersededBy("vrd_1")?.id).toBe("vrd_2");
  expect(store.supersededBy("vrd_2")).toBeUndefined();
  expect(store.latest("wazootech/wboard#1", "wazootech/wboard#9")?.id).toBe("vrd_2");
});

test("a second verdict superseding an already superseded one is refused, and so is an unknown one", () => {
  const { store, kinds } = world();
  store.append(rec(1), CONTEXT);
  store.append(rec(2, { supersedes: "vrd_1" }), CONTEXT);
  const before = kinds().length;
  expect(() => store.append(rec(3, { supersedes: "vrd_1" }), CONTEXT)).toThrow("already superseded");
  expect(() => store.append(rec(4, { supersedes: "vrd_99" }), CONTEXT)).toThrow("unknown");
  expect(() => store.append(rec(5, { supersedes: "vrd_2", pullRequest: "x/y#1" }), CONTEXT)).toThrow("another pull");
  expect(store.get("vrd_3")).toBeUndefined();
  expect(kinds()).toHaveLength(before);
});

test("a validation refusal writes nothing", () => {
  const { store, kinds } = world();
  const bad = rec(1, { status: "inconclusive" });
  expect(() => store.append(bad, CONTEXT)).toThrow("inconclusive_without_reason");
  expect(store.forWorkItem("wazootech/wboard#1")).toEqual([]);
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
  expect(() => store.append(rec(1), CONTEXT)).toThrow("append failed");
  expect(store.get("vrd_1")).toBeUndefined();
  expect(() => store.append({ ...rec(2), org: "other" }, CONTEXT)).toThrow("org");
});

test("a minGrade that is not a whole number from 1 to 5 is refused", () => {
  for (const minGrade of [0, 6, 2.5, Number.NaN]) {
    const r = rec(1, { requirement: { ...rec(1).requirement, minGrade } });
    expect(validateVerdict(r, CONTEXT)).toBe("malformed");
  }
});

test("the table refuses an update or a delete, and no source does either", async () => {
  const { store, sql } = world();
  store.append(rec(1), CONTEXT);
  expect(() => sql.exec("UPDATE verdicts SET work_item = 'x'")).toThrow("append-only");
  expect(() => sql.exec("DELETE FROM verdicts")).toThrow("append-only");
  for await (const path of new Glob("src/**/*.ts").scan(".")) {
    const text = await Bun.file(path).text();
    expect(text).not.toMatch(/UPDATE verdicts|DELETE FROM verdicts|REPLACE INTO verdicts/i);
  }
});

test("holds counts only holds, and provisional needs a settled seal", () => {
  const { store } = world();
  const checks = [
    { name: "ci", status: "holds" as const },
    { name: "live", status: "not_checked" as const },
  ];
  expect(store.holds(rec(1, { checks }))).toBe(1);
  expect(store.provisional(rec(1))).toBe(true);
  expect(store.provisional(rec(1, { checkpointId: "seal_missing" }))).toBe(true);
});

test("rebuild equals the live current verdict for one, a carried, and an iterate-then-pass chain", () => {
  const { store, events } = world();
  store.append(rec(1, { workItem: "wazootech/wboard#1" }), CONTEXT);
  store.append(rec(2, { workItem: "wazootech/wboard#2" }), CONTEXT);
  store.append(rec(3, { workItem: "wazootech/wboard#2", supersedes: "vrd_2", headSha: "h2" }), CONTEXT);
  const failing = { status: "fail" as const, findingTotals: { blocking: 1, minor: 0, nit: 0 } };
  store.append(rec(4, { workItem: "wazootech/wboard#3", ...failing }), CONTEXT);
  store.append(rec(5, { workItem: "wazootech/wboard#3", supersedes: "vrd_4" }), CONTEXT);
  const rebuilt = store.rebuild(events());
  for (const item of ["wazootech/wboard#1", "wazootech/wboard#2", "wazootech/wboard#3"])
    expect(String(rebuilt[item]?.id)).toBe(String(store.latest(item)?.id));
  expect(rebuilt["wazootech/wboard#2"]?.id).toBe("vrd_3");
  expect(rebuilt["wazootech/wboard#3"]?.id).toBe("vrd_5");
});

test("no event holds finding text, a path, or a body", () => {
  const { store, events } = world();
  const findings = [{ severity: "minor" as const, path: "src/secret-path.ts", line: 3 }];
  store.append(rec(1, { findings, findingTotals: { blocking: 0, minor: 1, nit: 0 } }), CONTEXT);
  const text = JSON.stringify(events());
  expect(text).not.toContain("secret-path");
  expect(text).not.toContain("a.ts");
});
