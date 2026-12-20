import { expect, test } from "bun:test";
import { safePath } from "@/core/verdict/finding-meta.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { validateVerdict } from "@/core/verdict/validate.ts";
import { CONTEXT, record } from "./verdict-fixture.ts";

const covering = (covers: string[]) => record({ coverage: { covers, syncHash: "s", syncBase: "b" } });

test("covers accepts real file names as GitHub lists them", () => {
  const names = ["LICENSE", "Dockerfile", ".gitignore", ".node-version", "docs/café notes.md", "a".repeat(40) + ".ts"];
  for (const name of names) expect(validateVerdict(covering([name]), CONTEXT)).toBeUndefined();
});

test("covers refuses an empty, absolute, dot-segment, control or over-long name", () => {
  const bad = ["", "/etc/x", "../x", "a/./b", "a//b", "a\nb", "a\u2028b", "x".repeat(1025)];
  for (const name of bad) expect(validateVerdict(covering([name]), CONTEXT)).toBe("field_not_metadata");
});

test("safePath keeps bare dotfiles and LICENSE, Dockerfile and Makefile, and still refuses prose", () => {
  for (const ok of [".gitignore", "LICENSE", "Dockerfile", "Makefile"]) expect(safePath(ok)).toBe(true);
  for (const bad of ["me@example.com", "this is a sentence", "README", "../x"]) expect(safePath(bad)).toBe(false);
});

test("a pointer must be an ID or a hash, and other evidence text may not hold an @", () => {
  const entry = (over: object) => [{ kind: "review" as const, pointer: "ws_rev", grade: 2 as const, ...over }];
  expect(validateVerdict(record({ evidence: entry({ pointer: "me@example.com" }) }), CONTEXT)).toBe(
    "field_not_metadata",
  );
  expect(validateVerdict(record({ evidence: entry({ pointer: "two words" }) }), CONTEXT)).toBe("field_not_metadata");
  expect(validateVerdict(record({ evidence: entry({ stoppedAt: "mail me@x.io" }) }), CONTEXT)).toBe(
    "field_not_metadata",
  );
  expect(
    validateVerdict(record({ evidence: entry({ pointer: "sha256:" + "a".repeat(64) }) }), CONTEXT),
  ).toBeUndefined();
});

test("workItem must be owner/repo#n", () => {
  for (const bad of ["wboard#1", "a/b", "a/b#x", "a b/c#1", "me@example.com"]) {
    expect(validateVerdict(record({ workItem: bad }), CONTEXT)).toBe("field_not_metadata");
  }
});

test("a record with the wrong shape is refused as malformed and never throws", () => {
  const broken = (over: object) => ({ ...record(), ...over }) as unknown as VerdictRecord;
  const cases = [
    broken({ verifier: undefined }),
    broken({ findings: "none" }),
    broken({ org: undefined }),
    broken({ coverage: null }),
    broken({ checks: [null] }),
    broken({ findings: [{ severity: "nit", path: 5 }] }),
    null as unknown as VerdictRecord,
  ];
  for (const c of cases) expect(validateVerdict(c, CONTEXT)).toBe("malformed");
});

test("a nested object missing a field the hash reads is malformed", () => {
  const base = record() as unknown as Record<string, unknown>;
  const req = base.requirement as Record<string, unknown>;
  const cases: Record<string, unknown>[] = [
    { ...base, requirement: {} },
    { ...base, requirement: { ...req, minGrade: "2" } },
    { ...base, requirement: { ...req, coverage: { paths: "x" } } },
    { ...base, findingTotals: {} },
    { ...base, carry: {} },
    { ...base, findings: [{}] },
    { ...base, checks: [{ name: "ci" }] },
    { ...base, evidence: [{ kind: "ci" }] },
    { ...base, evidence: [{ kind: "ci", pointer: "p", grade: 2, negativeControl: {} }] },
    { ...base, sameFamily: "maybe" },
    { ...base, recordedAt: "now" },
  ];
  for (const k of Object.keys(req)) {
    const rest = Object.fromEntries(Object.entries(req).filter(([key]) => key !== k));
    cases.push({ ...base, requirement: rest });
  }
  for (const c of cases) expect(validateVerdict(c as unknown as VerdictRecord, CONTEXT)).toBe("malformed");
});
