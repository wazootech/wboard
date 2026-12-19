import { describe, expect, test } from "bun:test";
import type { ProfileId } from "@/core/profile.ts";
import type { Verdict } from "@/backend/review-policy/verdict.ts";
import { agentProfileOf, type RunId } from "@/core/verdict/ids.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { capStatus, DEFAULT_REQUIREMENT } from "@/core/verdict/requirement.ts";
import type { EvidenceGrade } from "@/core/verdict/types.ts";
import { validateVerdict } from "@/core/verdict/validate.ts";
import { CONTEXT, producer, record } from "./verdict-fixture.ts";

/** Both names import into one file without a collision. */
const legacy: Verdict = "merge";
const modern: VerdictRecord["status"] = "pass";

describe("validateVerdict refuses", () => {
  test("a verifier run equal to the author run", () => {
    expect(validateVerdict(record({ verifier: producer({ runId: "ws_author" as RunId }) }), CONTEXT)).toBe("same_run");
  });
  test("a verifier agent profile equal to the author's", () => {
    const same = record().authorAgentProfile;
    expect(validateVerdict(record({ verifier: producer({ agentProfile: same }) }), CONTEXT)).toBe("same_agent_profile");
  });
  test("a non-run producer with a person or a run", () => {
    const classifier = (over: object) => record({ verifier: producer({ kind: "classifier", ...over }) });
    expect(validateVerdict(classifier({ runId: null }), CONTEXT)).toBe("non_run_producer_has_identity");
    expect(validateVerdict(classifier({ personProfile: null }), CONTEXT)).toBe("non_run_producer_has_identity");
  });
  test("a producer that is not the built-in reviewer", () => {
    const bare = { personProfile: null, runId: null, placement: null } as const;
    expect(validateVerdict(record({ verifier: producer({ kind: "webhook", ...bare }) }), CONTEXT)).toBe(
      "unregistered_producer",
    );
    const other = agentProfileOf({ role: "scribe", vendor: "v", family: "f", slug: "s", harness: "h" });
    expect(validateVerdict(record({ verifier: producer({ agentProfile: other }) }), CONTEXT)).toBe(
      "unregistered_producer",
    );
  });
  test("inconclusive with no reason", () => {
    expect(validateVerdict(record({ status: "inconclusive" }), CONTEXT)).toBe("inconclusive_without_reason");
  });
  test("a definition hash that is not the resolved one", () => {
    const ctx = { ...CONTEXT, definitionHash: "def" };
    expect(validateVerdict(record({ definitionHash: "other" }), ctx)).toBe("definition_hash_not_resolved");
    expect(validateVerdict(record({ definitionHash: "src1" }), ctx)).toBe("definition_hash_not_resolved");
    expect(validateVerdict(record({ definitionHash: "env1" }), ctx)).toBe("definition_hash_not_resolved");
  });
  test("a stamp on one side only", () => {
    expect(validateVerdict(record({ definitionHash: "def" }), CONTEXT)).toBe("definition_stamp_mismatch");
    expect(validateVerdict(record(), { ...CONTEXT, definitionHash: "def" })).toBe("definition_stamp_mismatch");
  });
  test("evidence with a grade outside 1 to 5", () => {
    for (const grade of [0, 6]) {
      const evidence = [{ kind: "review" as const, pointer: "p", grade: grade as EvidenceGrade }];
      expect(validateVerdict(record({ evidence }), CONTEXT)).toBe("evidence_grade_out_of_range");
    }
  });
  test("a pointer or stoppedAt over 200 characters", () => {
    const long = "x".repeat(201);
    const evidence = (over: object) => [{ kind: "review" as const, pointer: "p", grade: 2 as const, ...over }];
    expect(validateVerdict(record({ evidence: evidence({ pointer: long }) }), CONTEXT)).toBe("evidence_text_too_long");
    expect(validateVerdict(record({ evidence: evidence({ stoppedAt: long }) }), CONTEXT)).toBe(
      "evidence_text_too_long",
    );
  });
  test("a not_checked check vouched for as holding", () => {
    const checks = [{ name: "ci", status: "not_checked" as const }];
    expect(validateVerdict(record({ checks }), CONTEXT)).toBe("not_checked_counted_as_holds");
  });
  test("more than 32 findings", () => {
    const findings = Array.from({ length: 33 }, () => ({ severity: "nit" as const }));
    expect(validateVerdict(record({ findings }), CONTEXT)).toBe("too_many_findings");
  });
  test("a pass or pass_with_notes with blocking findings", () => {
    const findingTotals = { blocking: 1, minor: 0, nit: 0 };
    expect(validateVerdict(record({ findingTotals }), CONTEXT)).toBe("pass_with_blocking");
    expect(validateVerdict(record({ findingTotals, status: "pass_with_notes" }), CONTEXT)).toBe(
      "pass_with_notes_with_blocking",
    );
  });
});

describe("validateVerdict accepts", () => {
  test("the same person with distinct runs and agent profiles", () => {
    const r = record();
    expect(r.authorPersonProfile).toBe(r.verifier.personProfile as ProfileId);
    expect(validateVerdict(r, CONTEXT)).toBeUndefined();
  });
  test("the same model family, shown as sameFamily", () => {
    const r = record({ sameFamily: true });
    expect(r.verifier.family).toBe("claude");
    expect(validateVerdict(r, CONTEXT)).toBeUndefined();
  });
  test("an unstamped definition on both sides", () => {
    expect(validateVerdict(record({ definitionHash: null }), CONTEXT)).toBeUndefined();
  });
  test("a stamped definition equal to the resolved one", () => {
    expect(validateVerdict(record({ definitionHash: "def" }), { ...CONTEXT, definitionHash: "def" })).toBeUndefined();
  });
});

describe("requirement", () => {
  const paths = ["a.ts"];
  const waiver = { reason: "ok", expiresAt: 100, approver: "prof_b" };
  test("the defaults pass with no waiver", () => {
    expect(capStatus(record(), paths, 1).status).toBe("pass");
  });
  test("a missed higher grade caps at inconclusive", () => {
    const strict = record({ requirement: { ...DEFAULT_REQUIREMENT, minGrade: 4 } });
    expect(capStatus(strict, paths, 1)).toEqual({
      status: "inconclusive",
      inconclusiveReason: "evidence_below_required_grade",
    });
  });
  test("a missed negative control caps at inconclusive", () => {
    const strict = record({ requirement: { ...DEFAULT_REQUIREMENT, negativeControlFor: ["ci"] } });
    expect(capStatus(strict, paths, 1).inconclusiveReason).toBe("negative_control_missing");
  });
  test("a changed path outside covers caps at inconclusive", () => {
    expect(capStatus(record(), ["a.ts", "b.ts"], 1).inconclusiveReason).toBe("scope_not_checked");
  });
  test("a live waiver covers a miss; an expired or empty one does not", () => {
    const strict = record({ requirement: { ...DEFAULT_REQUIREMENT, minGrade: 4 } });
    expect(capStatus(strict, paths, 1, waiver).status).toBe("pass");
    expect(capStatus(strict, paths, 100, waiver).status).toBe("inconclusive");
    expect(capStatus(strict, paths, 1, { ...waiver, approver: "" }).status).toBe("inconclusive");
  });
  test("a fail stays a fail", () => {
    const strict = record({ status: "fail", requirement: { ...DEFAULT_REQUIREMENT, minGrade: 4 } });
    expect(capStatus(strict, paths, 1).status).toBe("fail");
  });
  test("both status names are distinct types", () => {
    expect([legacy, modern]).toEqual(["merge", "pass"]);
  });
});
