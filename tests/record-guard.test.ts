import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { signingKey, verified } from "@/core/delegation/sign.ts";
import { itemFromFields } from "@/core/scm/event-ref.ts";
import { DelegationEvents } from "@/worker/delegation-events.ts";
import { DelegationStore } from "@/worker/delegations.ts";
import { EventLog } from "@/worker/event-log.ts";
import { ADA, signedDelegation } from "./fixtures/delegation-fixture.ts";
import * as golden from "./fixtures/golden-records.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const SECRET = "ef".repeat(32);
afterEach(() => mock.restore());

describe("the last guard before a record is stored (#250)", () => {
  const store = () => {
    spyOn(console, "warn").mockImplementation(() => {});
    const sql = memorySql();
    sql.exec("DELETE FROM delegations");
    golden.registerGolden(sql);
    const log = new EventLog(sql, () => "acme");
    const delegations = new DelegationStore(sql, new DelegationEvents(log), signingKey(SECRET));
    return { log, delegations };
  };
  const named = (name: string) =>
    signedDelegation(SECRET, "acme", "dlg_1", name, Date.now(), { workItemRef: golden.ITEM });
  const item = (log: EventLog) => log.range(0, 10).map((e) => itemFromFields(e.subject));

  test.each(["draft", "grant"] as const)("a %s whose name fails is stored and signed without its reference", (how) => {
    const w = store();
    const given = named("other/app#7");
    const stored = how === "draft" ? w.delegations.draft(given) : w.delegations.grant(given, ADA);
    expect("workItemRef" in stored.granted || "workItemRef" in stored.effective).toBe(false);
    expect(verified(signingKey(SECRET), w.delegations.get("dlg_1")!)).toBe(true);
    expect(item(w.log)).toEqual([undefined]);
  });

  test("a name that holds keeps it, and terms signed wrongly are refused, never signed again", () => {
    const w = store();
    const forged = { ...named("other/app#7"), signature: "0".repeat(64) };
    expect(() => w.delegations.grant(forged, ADA)).toThrow("signature does not match");
    expect(() => w.delegations.draft(forged)).toThrow("signature does not match");
    expect(w.delegations.grant(named("acme/app#7"), ADA).granted.workItemRef).toEqual(golden.ITEM);
    expect(item(w.log)).toEqual([golden.ITEM]);
  });

  test("an event keeps its place in the log but loses fields the registry doesn't bear out", () => {
    const w = store();
    const { kind, actor, subject, terminal_code, failure_reason, ...rest } = golden.goldenEvent(true);
    const { activity, definition_hash, observed_at, detail, content_hashes, sensitive } = rest;
    const said = { activity, definition_hash, observed_at, detail, content_hashes, sensitive };
    const draft = { kind, actor, subject, terminal_code, failure_reason, ...said };
    w.log.append(draft);
    w.log.append({ ...draft, subject: { ...subject, work_item: "other/app#7" } });
    const stored = w.log.range(0, 10).filter((e) => e.kind === kind);
    expect(stored.map((e) => itemFromFields(e.subject))).toEqual([golden.ITEM, undefined]);
    expect(stored[1]!.subject.work_item).toBe("other/app#7");
  });
});
