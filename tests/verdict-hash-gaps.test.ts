import { describe, expect, test } from "bun:test";
import { fieldsRefusal } from "@/core/verdict/fields.ts";
import { verdictContentHash } from "@/core/verdict/hash.ts";
import type { VerdictId } from "@/core/verdict/ids.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { DEFAULT_REQUIREMENT } from "@/core/verdict/requirement.ts";
import { record } from "./verdict-fixture.ts";

const carry = { fromVerdict: "vrd_a" as VerdictId, oldHead: "h1", newHead: "h2", oldBase: "b1", newBase: "b2" };
const control = { mutation: "m", observedFailure: "f" };
const evidenceWith = (negativeControl: typeof control) => [
  { kind: "review" as const, pointer: "ws_rev", grade: 2 as const, checks: ["ci"], negativeControl },
];

describe("the content hash reads every field of a part (#417)", () => {
  const differs = (a: Partial<VerdictRecord>, b: Partial<VerdictRecord>) =>
    expect(verdictContentHash(record(a))).not.toBe(verdictContentHash(record(b)));

  test("each carry field", () => {
    const base = { carry };
    for (const key of Object.keys(carry) as (keyof typeof carry)[]) {
      differs(base, { carry: { ...carry, [key]: `${carry[key]}x` } });
    }
  });

  test("a check's name and its status", () => {
    differs({ checks: [{ name: "ci", status: "holds" }] }, { checks: [{ name: "lint", status: "holds" }] });
    differs({ checks: [{ name: "ci", status: "holds" }] }, { checks: [{ name: "ci", status: "not_checked" }] });
  });

  test("each negative control text", () => {
    const base = { evidence: evidenceWith(control) };
    differs(base, { evidence: evidenceWith({ ...control, mutation: "other" }) });
    differs(base, { evidence: evidenceWith({ ...control, observedFailure: "other" }) });
  });

  test("the named coverage paths", () => {
    const named = (paths: string[]) => ({ requirement: { ...DEFAULT_REQUIREMENT, coverage: { paths } } });
    differs(named(["a.ts"]), named(["b.ts"]));
    differs(named(["a.ts"]), { requirement: { ...DEFAULT_REQUIREMENT } });
  });
});

describe("requirement lists have a limit (#417)", () => {
  const paths = (n: number) => Array.from({ length: n }, (_, i) => `src/f${i}.ts`);
  const names = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`);

  test("1000 named paths are fine, 1001 are refused", () => {
    const withPaths = (n: number) => record({ requirement: { ...DEFAULT_REQUIREMENT, coverage: { paths: paths(n) } } });
    expect(fieldsRefusal(withPaths(1000))).toBeUndefined();
    expect(fieldsRefusal(withPaths(1001))).toBe("field_not_metadata");
  });

  test("1000 negative-control names are fine, 1001 are refused", () => {
    const withNames = (n: number) => record({ requirement: { ...DEFAULT_REQUIREMENT, negativeControlFor: names(n) } });
    expect(fieldsRefusal(withNames(1000))).toBeUndefined();
    expect(fieldsRefusal(withNames(1001))).toBe("field_not_metadata");
  });
});
