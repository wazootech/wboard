import { describe, expect, test } from "bun:test";
import { readReview } from "@/backend/review-policy/read-review.ts";
import { sha256Hex } from "@/core/log/hash.ts";
import { findingsMeta, MAX_FINDINGS } from "@/core/verdict/finding-meta.ts";
import { parseStatus } from "@/presence/run-wire.ts";

const SECRET = "SENTINEL-finding-text";
const MERGE = "BLOCKERS: 0\nWBOARD: REVIEW MERGE";
const status = (review: Record<string, unknown>) =>
  parseStatus(JSON.stringify({ type: "status", id: "r", state: "ended", review }));
const hash = "a".repeat(64);

describe("findingsMeta (#318)", () => {
  test("counts by severity, with list markup variants", () => {
    expect(findingsMeta("All fine.\n" + MERGE)).toEqual({ blocking: 0, minor: 0, nit: 0, items: [] });
    expect(findingsMeta(`nit: ${SECRET}\n${MERGE}`).nit).toBe(1);
    const text = `- minor: a\n* nit: b\n1. BLOCKING: c\n> Minor: d\n  2) blocking: e\nBLOCKERS: 2\nWBOARD: REVIEW ITERATE x`;
    const report = findingsMeta(text);
    expect([report.blocking, report.minor, report.nit]).toEqual([2, 2, 1]);
    expect(report.items.map((i) => i.severity)).toEqual(["minor", "nit", "blocking", "minor", "blocking"]);
  });

  test("folds invisible characters, and ignores a marker that does not start the line", () => {
    expect(findingsMeta("BLO\u200bCKING: x").blocking).toBe(1);
    expect(findingsMeta("see `BLOCKING: x` and text nit: y\n    code = 'minor: z'").items).toEqual([]);
  });

  test("reads path:line, and drops unsafe paths", () => {
    expect(findingsMeta("BLOCKING: src/foo.ts:42 bad").items).toEqual([
      { severity: "blocking", path: "src/foo.ts", line: 42 },
    ]);
    for (const path of ["../x.ts", "/etc/passwd", `${"a".repeat(300)}.ts`])
      expect(findingsMeta(`minor: ${path}:3 x`).items).toEqual([{ severity: "minor" }]);
  });

  test("counts a finding longer than the line cap", () => {
    const report = findingsMeta(`minor: ${"x".repeat(5000)}\n${MERGE}`);
    expect(report.minor).toBe(1);
  });

  test("reads more markdown forms and trims markup from paths", () => {
    for (const line of ["- **nit**: x", "`minor:` x", "+ minor: x", "### minor: x", "**minor:** x"])
      expect(findingsMeta(line).items).toHaveLength(1);
    expect(findingsMeta("minor: [src/a.ts:3] x").items).toEqual([{ severity: "minor", path: "src/a.ts", line: 3 }]);
    expect(findingsMeta("minor: **src/a.ts:3** x").items).toEqual([{ severity: "minor", path: "src/a.ts", line: 3 }]);
    expect(findingsMeta("minor: at 10:30 x").items).toEqual([{ severity: "minor" }]);
  });

  test("counts stay exact past the cap", () => {
    const report = findingsMeta(Array.from({ length: 40 }, () => "nit: x").join("\n"));
    expect(report.nit).toBe(40);
    expect(report.items).toHaveLength(MAX_FINDINGS);
  });

  test("never holds a finding's text", () => {
    const text = `BLOCKING: src/a.ts:1 ${SECRET}\nminor: ${SECRET}\n${MERGE}`;
    expect(JSON.stringify(findingsMeta(text))).not.toContain(SECRET);
    expect(JSON.stringify(readReview(`minor: ${SECRET}\n${MERGE}`))).not.toContain(SECRET);
  });
});

describe("readReview (#318)", () => {
  test("sets findings and the output hash for MERGE and ITERATE, and none for no verdict", () => {
    const merge = `nit: x\n${MERGE}`;
    expect(readReview(merge)).toEqual({
      verdict: "merge",
      summary: "",
      findings: { blocking: 0, minor: 0, nit: 1, items: [{ severity: "nit" }] },
      outputHash: sha256Hex(merge),
    });
    const iterate = "BLOCKING: src/a.ts:2 y\nBLOCKERS: 1\nWBOARD: REVIEW ITERATE fix y";
    expect(readReview(iterate)?.findings?.blocking).toBe(1);
    expect(readReview("BLOCKING: x\nno verdict")).toBeUndefined();
  });
});

describe("the host status wire carries findings (#318)", () => {
  const findings = { blocking: 1, minor: 0, nit: 2, items: [{ severity: "blocking" as const, path: "a.ts", line: 3 }] };

  test("a status with findings and an output hash round trips", () => {
    expect(status({ verdict: "iterate", summary: "s", findings, outputHash: hash })?.review).toEqual({
      verdict: "iterate",
      summary: "s",
      findings,
      outputHash: hash,
    });
  });

  test("a malformed output hash is dropped, and invalid findings drop only themselves", () => {
    expect(status({ verdict: "merge", summary: "", outputHash: "xyz" })?.review).toEqual({
      verdict: "merge",
      summary: "",
    });
    const bad = [
      { ...findings, blocking: -1 },
      { ...findings, minor: 10_001 },
      { ...findings, items: Array.from({ length: 33 }, () => ({ severity: "nit" })) },
      { ...findings, items: [{ severity: "fatal" }] },
      { ...findings, items: [{ severity: "nit", path: "a".repeat(201) }] },
      { ...findings, items: [{ severity: "nit", line: 0 }] },
      { ...findings, items: [{ severity: "nit", path: "../x" }] },
      "nope",
    ];
    for (const value of bad)
      expect(status({ verdict: "merge", summary: "", findings: value })?.review).toEqual({
        verdict: "merge",
        summary: "",
      });
  });

  test("an old status without findings parses unchanged", () => {
    expect(status({ verdict: "human", summary: "s" })?.review).toEqual({ verdict: "human", summary: "s" });
  });
});

describe("findingsMeta robustness and locations", () => {
  for (const ch of ["-", "#", "*"]) {
    for (const n of [80, 4000]) {
      test(`${n} '${ch}' reads fast with no findings`, () => {
        const start = performance.now();
        const report = findingsMeta(ch.repeat(n));
        expect(report.items).toHaveLength(0);
        expect(performance.now() - start).toBeLessThan(200);
      });
    }
  }

  test("reads a backticked location", () => {
    expect(findingsMeta("minor: `src/a.ts`:42 x").items).toEqual([{ severity: "minor", path: "src/a.ts", line: 42 }]);
  });

  test("reads brackets in a path", () => {
    expect(findingsMeta("nit: src/app/[id]/page.ts:4 x").items).toEqual([
      { severity: "nit", path: "src/app/[id]/page.ts", line: 4 },
    ]);
  });

  test("does not read a version as a path", () => {
    expect(findingsMeta("nit: v1.2:3 x").items).toEqual([{ severity: "nit" }]);
  });
});
