import { describe, expect, test } from "bun:test";
import { sealOf } from "@/backend/review-policy/seal-scope.ts";
import { project, projectionOf } from "@/core/delegation/project.ts";
import { exportLines, verifyExport } from "@/core/log/export.ts";
import { eventHash, genesisHash } from "@/core/log/hash.ts";
import type { RunRecord } from "@/core/run.ts";
import { itemFields, itemFromFields } from "@/core/scm/event-ref.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import { signWaiver, verifiedWaiver, waiverKey, waiverProblem } from "@/core/seal/waiver.ts";
import { sealProblem } from "@/core/seal/rollup.ts";
import { cleanVerdict } from "@/core/verdict/clean.ts";
import { verdictContentHash } from "@/core/verdict/hash.ts";
import { fieldsRefusal } from "@/core/verdict/fields.ts";
import { DelegationEvents } from "@/worker/delegation-events.ts";
import { loadDelegation, saveDelegation } from "@/worker/delegation-rows.ts";
import { EventLog } from "@/worker/event-log.ts";
import { VerdictEvents } from "@/worker/verdict-events.ts";
import { isFaithfulCarry } from "@/worker/verdict-carry-check.ts";
import { ADA, signedDelegation } from "./fixtures/delegation-fixture.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import * as golden from "./fixtures/golden-records.ts";

/** PLAIN is what main at a919253 computes for these records: a record without a reference hashes the same still. */
const PLAIN = {
  event: "7095a06ae57513dac6a4292beed100c09169b718851fef60e27f2d537c3de577",
  verdict: "fcb9bb94851cd9d016cc2a996ec872d3ac0e67989933173a837bce3f834ca311",
  seal: "f1b2de41cb98f1eb1a462558ad7418cfef3cc10d4bf69f4fb40e6137dc994053",
  terms: "497f220bfe5a6c6bfea71bd726804626cd16ef480ea8f2f2f3f7fb6fb9bad06e",
  delegationSignature: "deb0357c86d5635ea1692a0bd4b89c2eacd0011201ba7edc1a49ad8dd1c11bb6",
  waiverSignature: "1a46f48ec65345ba09fb15df1ad94b9b4424dfda93e23cd24d31f3bf1ac74910",
  revocationSignature: "84918ae53336db1aaa1bde1871ec318f877f1f10d8c32011ace81f7ed44b0691",
};

/** REFERRED is the same records with their references: the values S9 must write. A revocation names no repository. */
const REFERRED = {
  ...PLAIN,
  event: "36bd03b788c9d4e05cea700ea3c5aa0508b7c62139213dd4c059d133e3ebf411",
  verdict: "377e936ce359aaef0cf6ca37f61136279a275626e6ae654562fadc9d2ad48a2f",
  seal: "671e06a8201c74f8bb4506b3c29dde01ffeff87a3a4affb291351add44456641",
  terms: "032b7f4b3bacbef6e2b406344541ef7887377f8b2bccc7d241db4370687cf658",
  delegationSignature: "7b6e25f3ef0eedf32225ea4786b1756d9b61408cdca13fe9f1829a2b251ea407",
  waiverSignature: "0c653b3f2040e08d6e0480ddc0d453e5a130404b533b8e81c09a3fa99d3dba1a",
};

const NAMED: RepoRef = { ...golden.REPO, binding: { ...golden.REPO.binding, id: "app" } };

describe("settled records and repository references (#250)", () => {
  test("a record without a reference hashes and signs as main did", () => {
    expect(golden.goldenHashes(false)).toEqual(PLAIN);
  });

  test("a record with a reference hashes and signs it", () => {
    expect(golden.goldenHashes(true)).toEqual(REFERRED);
  });

  test("a stored verdict and an exported log keep the references", () => {
    const record = golden.goldenVerdict(true);
    const stored = cleanVerdict(record);
    expect([stored.workItemRef, stored.changeRef]).toEqual([golden.ITEM, golden.CHANGE]);
    expect(verdictContentHash(JSON.parse(JSON.stringify(stored)))).toBe(REFERRED.verdict);
    expect(fieldsRefusal(record)).toBe(fieldsRefusal(golden.goldenVerdict(false)));
    const event = { ...golden.goldenEvent(true), seq: 1, id: "evt_1", prev_hash: genesisHash("acme") };
    const header = { format: "wboard-event-export" as const, schema_version: 1, org: "acme", from_seq: 1, to_seq: 1 };
    const text = exportLines({ ...header, anchor_prev_hash: event.prev_hash, exported_by: "p", exported_at: 1 }, [
      { ...event, event_hash: eventHash(event) },
    ]);
    expect(verifyExport(text)).toEqual({ ok: true, count: 1 });
    expect(verifyExport(text.replace('"item_id":"7"', '"item_id":"8"')).ok).toBe(false);
  });

  test("a carry keeps the old record's references, and may add one", () => {
    const old = golden.goldenVerdict(true);
    const carry = { ...old, carry: { ...old.carry!, oldHead: old.headSha, oldBase: old.baseSha } };
    expect(isFaithfulCarry(carry, old)).toBe(true);
    const { workItemRef: _item, ...dropped } = carry;
    expect(isFaithfulCarry(dropped, old)).toBe(false);
    const { changeRef: _change, ...unchanged } = carry;
    expect(isFaithfulCarry(unchanged, old)).toBe(false);
    expect(isFaithfulCarry(carry, golden.goldenVerdict(false))).toBe(true);
  });

  test("a recapture keeps the reference of the seal it replaces, for that repository only", () => {
    const prior = [golden.goldenSeal(true)];
    const run = { id: "run_1", delegation: "dlg_1", attempts: [] } as unknown as RunRecord;
    const scope = golden.goldenSeal(false).scopes[0]!;
    expect(sealOf("acme", run, scope, prior, 9).scopes[0]!.repositoryRef).toEqual(golden.REPO);
    const other = sealOf("acme", run, { ...scope, repository: "acme/other" }, prior, 9);
    expect("repositoryRef" in other.scopes[0]!).toBe(false);
  });

  test("a reference with a name for an ID, another number, or a missing scope is not storable", () => {
    const record = golden.goldenVerdict(true);
    const bad = [
      { workItemRef: { ...golden.ITEM, repo: NAMED } },
      { workItemRef: { ...golden.ITEM, id: "8" } },
      { changeRef: { ...golden.CHANGE, repo: NAMED } },
      { changeRef: { ...golden.CHANGE, id: "7" } },
      { workItemRef: null as never },
    ];
    for (const over of bad) expect(fieldsRefusal({ ...record, ...over })).toBe("field_not_metadata");
    const seal = golden.goldenSeal(true);
    const named = { ...seal, scopes: [{ ...seal.scopes[0]!, repositoryRef: NAMED }] };
    expect(sealProblem(seal)).toBeUndefined();
    expect(sealProblem(named)).toContain("a name as its binding ID");
    const key = waiverKey(golden.KEY);
    const signed = (scopeRefs: RepoRef[]) => signWaiver(key, { ...golden.goldenWaiver(true), scopeRefs });
    expect(waiverProblem(signed([golden.REPO]), 5500)).toBeUndefined();
    expect(waiverProblem(signed([NAMED]), 5500)).toContain("a name as its binding ID");
    expect(waiverProblem(signed([]), 5500)).toContain("one repository reference for each scope");
    expect(verifiedWaiver(key, { ...signed([golden.REPO]), scopeRefs: undefined })).toBe(false);
  });

  test("a delegation's reference reaches its events and their projection, and a name for an ID is not stored", () => {
    const sql = memorySql();
    const log = new EventLog(sql, () => "acme");
    const events = new DelegationEvents(log);
    const held = signedDelegation("s", "acme", "dlg_1", "acme/app#7", 0, { workItemRef: golden.ITEM });
    saveDelegation(sql, held, true);
    events.drafted(held, 1);
    events.granted(held, ADA, 2);
    expect(loadDelegation(sql, "dlg_1")!.granted.workItemRef).toEqual(golden.ITEM);
    const logged = log.range(0, 10);
    expect(logged.map((e) => itemFromFields(e.subject))).toEqual([golden.ITEM, golden.ITEM]);
    expect(project(logged).dlg_1!.item).toEqual(projectionOf(held).item!);
    expect(projectionOf(held).item).toEqual(itemFields(golden.ITEM));
    const named = { ...golden.ITEM, repo: NAMED };
    const bad = signedDelegation("s", "acme", "dlg_2", "acme/app#7", 0, { workItemRef: named });
    expect(() => saveDelegation(sql, bad, true)).toThrow("a name as its binding ID");
    expect(loadDelegation(sql, "dlg_2")).toBeUndefined();
  });

  test("a verdict's reference reaches its event", () => {
    const sql = memorySql();
    const log = new EventLog(sql, () => "acme");
    new VerdictEvents(log).recorded(golden.goldenVerdict(true), "c".repeat(64));
    expect(itemFromFields(log.range(0, 1)[0]!.subject)).toEqual(golden.ITEM);
  });
});
