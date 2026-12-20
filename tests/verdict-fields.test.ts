import { expect, test } from "bun:test";
import { safePath } from "@/core/verdict/finding-meta.ts";
import { verdictContentHash } from "@/core/verdict/hash.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { validateVerdict } from "@/core/verdict/validate.ts";
import { CONTEXT, producer, record } from "./verdict-fixture.ts";

const PROSE = ["me@example.com", "sk_live_" + "a1B2c3D4".repeat(4), "this is a sentence", "see the fix"];

const find = (f: object) =>
  record({ findings: [{ severity: "nit" as const, ...f }], findingTotals: { blocking: 0, minor: 0, nit: 1 } });

test("safePath refuses a segment with a run of 32 hex or base64 characters", () => {
  expect(safePath("src/" + "a".repeat(32) + ".ts")).toBe(false);
  expect(safePath("src/" + "Ab1+".repeat(8))).toBe(false);
  expect(safePath("src/" + "a".repeat(31) + ".ts")).toBe(true);
  expect(safePath("src/core/verdict/finding-meta.ts")).toBe(true);
});

test("an email, a token and a sentence are refused as a path, a covered path or a check name", () => {
  for (const s of PROSE) {
    expect(validateVerdict(find({ path: s }), CONTEXT)).toBe("field_not_metadata");
    expect(validateVerdict(record({ coverage: { covers: [s], syncHash: "s", syncBase: "b" } }), CONTEXT)).toBe(
      "field_not_metadata",
    );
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

test("a textHash changes the hash against the same finding without one", () => {
  const without = verdictContentHash(find({}));
  expect(verdictContentHash(find({ textHash: "a".repeat(64) }))).not.toBe(without);
  expect(verdictContentHash(find({ textHash: undefined }))).toBe(without);
});
