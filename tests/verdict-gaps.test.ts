import { describe, expect, test } from "bun:test";
import { compareBytes } from "@/core/verdict/bytes.ts";
import { evidenceRefusal } from "@/core/verdict/evidence.ts";
import { findingsMeta, safePath } from "@/core/verdict/finding-meta.ts";
import { type AgentProfileId, agentProfileOf, agentProfileParts } from "@/core/verdict/ids.ts";
import { capStatus, DEFAULT_REQUIREMENT } from "@/core/verdict/requirement.ts";
import { type LiveState, staleness } from "@/core/verdict/staleness.ts";
import { syncHashOf } from "@/core/verdict/sync-hash.ts";
import { record } from "./verdict-fixture.ts";

const waiver = { reason: "ok", approver: "prof_b", expiresAt: 10 };

describe("requirement caps (#417)", () => {
  test("a waiver with an empty reason does not count, and a full one does", () => {
    const strict = record({ requirement: { ...DEFAULT_REQUIREMENT, minGrade: 4 } });
    expect(capStatus(strict, ["a.ts"], 1, { ...waiver, reason: "" }).status).toBe("inconclusive");
    expect(capStatus(strict, ["a.ts"], 1, waiver).status).toBe("pass");
  });

  test("a record with the required negative control passes; pass_with_notes is capped too", () => {
    const need = { ...DEFAULT_REQUIREMENT, negativeControlFor: ["ci"] };
    const control = { mutation: "m", observedFailure: "f" };
    const withControl = record({
      requirement: need,
      evidence: [{ kind: "review", pointer: "ws_rev", grade: 2, checks: ["ci"], negativeControl: control }],
    });
    expect(capStatus(withControl, ["a.ts"], 1).status).toBe("pass");
    expect(capStatus(record({ requirement: need }), ["a.ts"], 1)).toEqual({
      status: "inconclusive",
      inconclusiveReason: "negative_control_missing",
    });
    const noted = record({ status: "pass_with_notes", requirement: need });
    expect(capStatus(noted, ["a.ts"], 1).status).toBe("inconclusive");
  });

  test("named coverage paths are used instead of every changed path", () => {
    const named = record({ requirement: { ...DEFAULT_REQUIREMENT, coverage: { paths: ["a.ts"] } } });
    expect(capStatus(named, ["a.ts", "zzz.ts"], 1).status).toBe("pass");
    const missing = record({ requirement: { ...DEFAULT_REQUIREMENT, coverage: { paths: ["b.ts"] } } });
    expect(capStatus(missing, ["a.ts"], 1)).toMatchObject({ inconclusiveReason: "scope_not_checked" });
  });
});

describe("staleness (#417)", () => {
  const files = [
    { path: "a.ts", sha: "s1" },
    { path: "b.ts", sha: "s2" },
  ];
  const verdict = record({
    coverage: { covers: ["a.ts", "b.ts"], syncHash: syncHashOf(files), syncBase: "b" },
  });
  const live = (over: Partial<LiveState>): LiveState => ({
    identity: "wbdiff-v1:sha256:abc",
    paths: ["a.ts", "b.ts"],
    files,
    baseTip: "t",
    baseChanges: undefined,
    ...over,
  });

  test("one touched path among several makes the record stale", () => {
    const touched = { paths: ["x.ts", "b.ts", "y.ts"], cut: false };
    expect(staleness(verdict, live({ baseChanges: touched }))).toEqual({ stale: true, reason: "base_touched" });
    expect(staleness(verdict, live({ baseChanges: { paths: ["x.ts"], cut: false } }))).toEqual({ stale: false });
  });
});

describe("evidence prose (#417)", () => {
  const entry = (checks: string[]) => record({ evidence: [{ kind: "review", pointer: "ws_rev", grade: 2, checks }] });
  test("one line of prose among plain lines is refused", () => {
    const prose = entry(["ci"]);
    prose.evidence[0] = { ...prose.evidence[0], stoppedAt: "line one\nline two" };
    expect(evidenceRefusal(prose)).toBe("field_not_metadata");
    expect(
      evidenceRefusal(record({ evidence: [{ kind: "review", pointer: "ws_rev", grade: 2, stoppedAt: "ok" }] })),
    ).toBe(undefined);
  });
});

describe("compareBytes", () => {
  test("orders by byte, then by length", () => {
    expect(compareBytes("b", "ab")).toBeGreaterThan(0);
    expect(compareBytes("ab", "b")).toBeLessThan(0);
    expect(compareBytes("a", "ab")).toBeLessThan(0);
    expect(compareBytes("abc", "ab")).toBeGreaterThan(0);
    expect(compareBytes("ab", "ab")).toBe(0);
    expect(compareBytes("\u00e9", "z")).toBeGreaterThan(0);
  });
});

describe("agent profile ids", () => {
  const parts = { role: "writer", vendor: "v", family: "f", slug: "s", harness: "h" };
  test("an empty part or a colon is refused", () => {
    for (const key of Object.keys(parts)) {
      expect(() => agentProfileOf({ ...parts, [key]: "" })).toThrow();
      expect(() => agentProfileOf({ ...parts, [key]: "a:b" })).toThrow();
    }
  });
  test("too many or too few parts have no parts", () => {
    expect(agentProfileParts("a:b:c:d:e:f" as AgentProfileId)).toBeUndefined();
    expect(agentProfileParts("a:b:c:d" as AgentProfileId)).toBeUndefined();
    expect(agentProfileParts(agentProfileOf(parts))).toEqual(parts);
  });
});

describe("finding meta", () => {
  test("a finding inside a fence is not counted, and one after it is", () => {
    const text = ["```", "BLOCKING: in the fence", "```", "BLOCKING: after it"].join("\n");
    expect(findingsMeta(text)).toMatchObject({ blocking: 1, items: [{ severity: "blocking" }] });
  });
  test("a path with unbalanced brackets or past the length limit is dropped", () => {
    expect(safePath("src/a[1.ts")).toBe(false);
    expect(safePath("src/(a]/b.ts")).toBe(false);
    expect(safePath("src/[a]/b.ts")).toBe(true);
    expect(safePath(`${"a/".repeat(98)}b.ts`)).toBe(true);
    expect(safePath(`${"a/".repeat(98)}bb.ts`)).toBe(false);
    expect(findingsMeta("nit: see src/a[1.ts:4").items[0]).toEqual({ severity: "nit" });
  });
});
