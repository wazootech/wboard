import { expect, test } from "bun:test";
import { cleanVerdict } from "@/core/verdict/clean.ts";
import type { VerdictId } from "@/core/verdict/ids.ts";
import { safePath } from "@/core/verdict/finding-meta.ts";
import { malformed } from "@/core/verdict/shape.ts";
import { verdictContentHash } from "@/core/verdict/hash.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { validateVerdict } from "@/core/verdict/validate.ts";
import { CONTEXT, producer, record } from "./verdict-fixture.ts";

const PROSE = ["me@example.com", "sk_live_" + "a1B2c3D4".repeat(4), "this is a sentence", "see the fix"];

const find = (f: object) =>
  record({ findings: [{ severity: "nit" as const, ...f }], findingTotals: { blocking: 0, minor: 0, nit: 1 } });

test("malformed refuses each field of the wrong type, called directly (#425)", () => {
  const over = (o: object) => malformed({ ...record(), ...o });
  expect(malformed(record())).toBe(false);
  const finding = { severity: "nit" as const };
  expect(over({ findings: [{ ...finding, path: 5 }] })).toBe(true);
  expect(over({ findings: [{ ...finding, textHash: 5 }] })).toBe(true);
  expect(over({ findings: "" })).toBe(true);
  expect(over({ checks: "" })).toBe(true);
  const req = record().requirement;
  expect(over({ requirement: { ...req, coverage: { paths: "x" } } })).toBe(true);
  expect(over({ requirement: { ...req, negativeControlFor: [5] } })).toBe(true);
  const ev = record().evidence[0] ?? { kind: "k", pointer: "p", grade: 1 };
  expect(over({ evidence: [{ ...ev, checks: [5] }] })).toBe(true);
});

test("safePath refuses a segment with a run of 32 hex or base64 characters", () => {
  expect(safePath("src/" + "a".repeat(32) + ".ts")).toBe(false);
  expect(safePath("src/" + "Ab1+".repeat(8))).toBe(false);
  expect(safePath("src/" + "a".repeat(31) + ".ts")).toBe(true);
  expect(safePath("src/core/verdict/finding-meta.ts")).toBe(true);
});

test("an email, a token and a sentence are refused as a finding path or a check name", () => {
  for (const s of PROSE) {
    expect(validateVerdict(find({ path: s }), CONTEXT)).toBe("field_not_metadata");
    expect(validateVerdict(record({ checks: [{ name: s, status: "holds" }], evidence: [] }), CONTEXT)).toBe(
      "field_not_metadata",
    );
  }
});

test("a check name must match the slug form", () => {
  const named = (name: string) => record({ checks: [{ name, status: "holds" }], evidence: [] });
  expect(validateVerdict(named("unit.tests-1"), CONTEXT)).toBeUndefined();
  expect(validateVerdict(named("A"), CONTEXT)).toBe("field_not_metadata");
  expect(validateVerdict(named("a".repeat(65)), CONTEXT)).toBe("field_not_metadata");
});

test("control characters and U+2028 are refused in evidence and identifiers", () => {
  for (const bad of ["a\nb", "a\u2028b", "a\u2029b", "a\tb", "a\u0000b"]) {
    const evidence = [{ kind: "review" as const, pointer: bad, grade: 2 as const }];
    expect(validateVerdict(record({ evidence }), CONTEXT)).toBe("field_not_metadata");
    expect(validateVerdict(record({ workItem: bad }), CONTEXT)).toBe("field_not_metadata");
  }
});

test("an unbounded identifier is refused", () => {
  const long = "x".repeat(201);
  expect(validateVerdict(record({ org: long }), CONTEXT)).toBe("field_not_metadata");
  expect(validateVerdict(record({ headSha: long }), CONTEXT)).toBe("field_not_metadata");
  expect(validateVerdict(record({ verifier: producer({ outputHash: long }) }), CONTEXT)).toBe("field_not_metadata");
});

test("a line, recordedAt or total that is not a safe integer is refused, so the hash never throws", () => {
  expect(validateVerdict(find({ line: 1.5 }), CONTEXT)).toBe("field_not_integer");
  expect(validateVerdict(record({ recordedAt: Number.NaN }), CONTEXT)).toBe("field_not_integer");
  expect(validateVerdict(record({ recordedAt: 2 ** 60 }), CONTEXT)).toBe("field_not_integer");
  expect(validateVerdict(record({ findingTotals: { blocking: 0, minor: 0.5, nit: 0 } }), CONTEXT)).toBe(
    "field_not_integer",
  );
});

test("an unknown status, severity, check status or placement is refused", () => {
  const bad = (over: object) => record(over as Partial<VerdictRecord>);
  expect(validateVerdict(bad({ status: "great" }), CONTEXT)).toBe("unknown_enum");
  expect(validateVerdict(find({ severity: "huge" }), CONTEXT)).toBe("unknown_enum");
  expect(validateVerdict(bad({ checks: [{ name: "ci", status: "maybe" }] }), CONTEXT)).toBe("unknown_enum");
  expect(validateVerdict(bad({ verifier: producer({ placement: "moon" as never }) }), CONTEXT)).toBe("unknown_enum");
});

test("one bad path among good ones is refused, in covers and in the requirement's paths (#417)", () => {
  const covers = ["a.ts", "../b.ts", "c.ts"];
  expect(validateVerdict(record({ coverage: { covers, syncHash: "s", syncBase: "b" } }), CONTEXT)).toBe(
    "field_not_metadata",
  );
  const coverage = { paths: ["a.ts", "../b.ts", "c.ts"] };
  const requirement = { ...record().requirement, coverage };
  expect(validateVerdict(record({ requirement }), CONTEXT)).toBe("field_not_metadata");
  const good = { ...record().requirement, coverage: { paths: ["a.ts", "c.ts"] } };
  expect(validateVerdict(record({ requirement: good }), CONTEXT)).toBeUndefined();
});

test("evidence with a formal entry, and a carry, read back as written (#417)", () => {
  const carry = { fromVerdict: "vrd_0" as VerdictId, oldHead: "h0", newHead: "h", oldBase: "b0", newBase: "b" };
  const evidence = [{ kind: "formal" as const, pointer: "p", grade: 3 as const, formal: { trust: "kernel" } }];
  const written = record({ carry, evidence, supersedes: "vrd_0" as VerdictId });
  expect(cleanVerdict(written)).toEqual(written);
});

test("a wrong type in a nullable, optional or list field, or in formal, is malformed (#417)", () => {
  const base = record();
  const v = base.verifier;
  const ev = { kind: "review", pointer: "ws_rev", grade: 2 };
  const wrong: [string, object][] = [
    ["patchIdentity", { patchIdentity: 5 }],
    ["definitionHash", { definitionHash: 5 }],
    ["checkpointId", { checkpointId: 5 }],
    ["delegationId", { delegationId: 5 }],
    ["pullRequest", { pullRequest: 5 }],
    ["supersedes", { supersedes: 5 }],
    ["countersignerProfile", { countersignerProfile: 5 }],
    ["gitPatchId", { gitPatchId: 5 }],
    ["inconclusiveReason", { inconclusiveReason: 5 }],
    ["verifier.runId", { verifier: { ...v, runId: 5 } }],
    ["verifier.personProfile", { verifier: { ...v, personProfile: 5 } }],
    ["verifier.placement", { verifier: { ...v, placement: 5 } }],
    ["checks list", { checks: "ci" }],
    ["evidence list", { evidence: {} }],
    ["covers list", { coverage: { ...base.coverage, covers: "a.ts" } }],
    ["covers entry", { coverage: { ...base.coverage, covers: [5] } }],
    ["findings entry", { findings: [5] }],
    ["negativeControlFor", { requirement: { ...base.requirement, negativeControlFor: "ci" } }],
    ["formal not an object", { evidence: [{ ...ev, formal: "kernel" }] }],
    ["formal value", { evidence: [{ ...ev, formal: { trust: 5 } }] }],
    ["evidence checks", { evidence: [{ ...ev, checks: "ci" }] }],
    ["evidence stoppedAt", { evidence: [{ ...ev, stoppedAt: 5 }] }],
    ["finding line", { findings: [{ severity: "nit", line: "4" }] }],
  ];
  for (const [name, over] of wrong) expect({ name, bad: malformed({ ...base, ...over }) }).toEqual({ name, bad: true });
  expect(malformed({ ...base, evidence: [{ ...ev, formal: { trust: "kernel" } }] })).toBe(false);
  expect(malformed(base)).toBe(false);
});

test("a textHash changes the hash against the same finding without one", () => {
  const without = verdictContentHash(find({}));
  expect(verdictContentHash(find({ textHash: "a".repeat(64) }))).not.toBe(without);
  expect(verdictContentHash(find({ textHash: undefined }))).toBe(without);
});

test("a path with a space is covered and accepted in the requirement's paths (#323)", () => {
  const coverage = { paths: ["docs/my file.md"] };
  const requirement = { ...record().requirement, coverage };
  const covers = ["docs/my file.md"];
  expect(
    validateVerdict(record({ requirement, coverage: { covers, syncHash: "s", syncBase: "b" } }), CONTEXT),
  ).toBeUndefined();
});

test("an ID or hash field that is a sentence is refused (#323)", () => {
  const s = "this is a sentence";
  const base = record();
  const refused = (r: VerdictRecord) => validateVerdict(r, CONTEXT) === "field_not_metadata";
  expect(refused(record({ checkpointId: s }))).toBe(true);
  expect(refused(record({ authorRunId: s as never }))).toBe(true);
  expect(refused(record({ authorPersonProfile: s as never }))).toBe(true);
  expect(refused(record({ countersignerProfile: s as never }))).toBe(true);
  expect(refused(record({ coverage: { ...base.coverage, syncHash: s } }))).toBe(true);
  expect(refused(record({ coverage: { ...base.coverage, syncBase: s } }))).toBe(true);
  for (const k of ["runId", "personProfile", "outputHash"] as const) {
    expect(refused(record({ verifier: { ...base.verifier, [k]: s } }))).toBe(true);
  }
  const ev = { kind: "formal" as const, pointer: "p", grade: 3 as const, formal: { trust: s } };
  expect(refused(record({ evidence: [ev] }))).toBe(true);
  expect(refused(record({ evidence: [{ ...ev, formal: { [s]: "x" } }] }))).toBe(true);
  expect(refused(record({ delegationId: s }))).toBe(true);
  expect(refused(record({ gitPatchId: s }))).toBe(true);
  expect(refused(record({ pullRequest: s }))).toBe(true);
});
