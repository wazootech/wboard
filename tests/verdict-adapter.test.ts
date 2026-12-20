import { describe, expect, test } from "bun:test";
import type { ReviewReport } from "@/backend/review-policy/verdict.ts";
import type { ProfileId } from "@/core/profile.ts";
import { fromReviewer } from "@/core/verdict/from-reviewer.ts";
import type { RunId } from "@/core/verdict/ids.ts";
import { pathsBeforeCut } from "@/core/verdict/diff-parse.ts";
import type { ReviewerInput } from "@/core/verdict/reviewer-input.ts";

const NONE = { blocking: 0, minor: 0, nit: 0, items: [] };
const merge = (findings?: ReviewReport["findings"], extra: Partial<ReviewReport> = {}): ReviewReport => ({
  verdict: "merge",
  summary: "",
  findings,
  outputHash: "a".repeat(64),
  ...extra,
});

function input(over: Partial<ReviewerInput> = {}): ReviewerInput {
  return {
    report: merge(NONE),
    review: {
      pullRequest: "wazootech/wboard#9",
      round: 1,
      head: "h1",
      baseSha: "b1",
      patchIdentity: "wbdiff-v1:sha256:abc",
      syncHash: "s".repeat(64),
      syncBase: "b1",
      truncated: false,
    },
    cover: { changedPaths: ["a.ts", "b.ts"], coveredPaths: ["a.ts", "b.ts"], diffCut: false, issueCut: false },
    ci: "green",
    workItem: "wazootech/wboard#1",
    writer: { runId: "ws_w" as RunId, model: "claude-opus-4", harness: "cc", personProfile: "prof_a" as ProfileId },
    reviewer: { runId: "ws_r" as RunId, model: "gpt-5", harness: "codex", placement: "local" },
    delegationId: null,
    definitionHash: null,
    checkpointId: null,
    now: 5,
    ...over,
  };
}

const run = (over: Partial<ReviewerInput> = {}) => {
  const out = fromReviewer(input(over));
  if (!out.ok) throw new Error(`refused: ${out.refusal}`);
  return out.record;
};

describe("status mapping", () => {
  test("MERGE with no findings passes", () => expect(run().status).toBe("pass"));
  test("MERGE with only nits passes with notes", () => {
    expect(run({ report: merge({ ...NONE, nit: 1, items: [{ severity: "nit" }] }) }).status).toBe("pass_with_notes");
  });
  test("MERGE with a minor passes with notes and counts it", () => {
    const r = run({ report: merge({ ...NONE, minor: 1, items: [{ severity: "minor", path: "a.ts", line: 3 }] }) });
    expect(r.status).toBe("pass_with_notes");
    expect(r.findingTotals.minor).toBeGreaterThan(0);
  });
  test("MERGE with unknown findings passes with notes, marked", () => {
    const r = run({ report: merge(undefined, { outputHash: undefined }) });
    expect(r.status).toBe("pass_with_notes");
    expect(r.checks).toContainEqual({ name: "notes_unknown", status: "not_checked" });
    expect(r.verifier.outputHash).toStartWith("line:");
  });
  test("MERGE with a blocking finding is inconclusive for a person", () => {
    const r = run({ report: merge({ ...NONE, blocking: 1, items: [{ severity: "blocking" }] }) });
    expect([r.status, r.inconclusiveReason]).toEqual(["inconclusive", "needs_person"]);
  });
  test("ITERATE fails; HUMAN needs a person", () => {
    expect(run({ report: { verdict: "iterate", summary: "fix a" } }).status).toBe("fail");
    const r = run({ report: { verdict: "human", summary: "decide" } });
    expect([r.status, r.inconclusiveReason]).toEqual(["inconclusive", "needs_person"]);
  });
});

describe("coverage", () => {
  test("a cut diff shrinks covers", () => {
    const cover = { changedPaths: ["a.ts", "b.ts"], coveredPaths: ["a.ts"], diffCut: true, issueCut: false };
    expect(run({ cover }).coverage.covers).toEqual(["a.ts"]);
  });
  test("an issue cut records scope_not_checked", () => {
    const cover = { changedPaths: ["a.ts"], coveredPaths: ["a.ts"], diffCut: false, issueCut: true };
    expect(run({ cover }).checks).toContainEqual({ name: "scope_not_checked", status: "not_checked" });
  });
  test("pathsBeforeCut keeps only whole blocks before the cut", () => {
    const block = (p: string) => `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n@@ -1 +1 @@\n-x\n+y\n`;
    const diff = block("a.ts") + block("b.ts");
    expect(pathsBeforeCut(diff, diff.length)).toEqual(["a.ts", "b.ts"]);
    expect(pathsBeforeCut(diff, block("a.ts").length + 5)).toEqual(["a.ts"]);
  });
});

describe("ci mapping", () => {
  test.each([
    ["green", "holds"],
    ["red", "broken"],
    ["pending", "not_checked"],
    ["unavailable", "not_checked"],
  ] as const)("%s is %s", (ci, status) => {
    const r = run({ ci });
    expect(r.checks[0]).toEqual({ name: "required_checks", status });
    expect(r.evidence.some((e) => e.kind === "ci" && e.grade === 4)).toBe(ci === "green");
  });
  test("red CI never leaves a plain pass", () => expect(run({ ci: "red" }).status).toBe("pass_with_notes"));
});

describe("producer", () => {
  test("a host reviewer is local", () => expect(run().verifier.placement).toBe("local"));
  test("same-family models are sameFamily", () => {
    const r = run({
      reviewer: { runId: "ws_r" as RunId, model: "claude-opus-4-1", harness: "cc", placement: "cloud" },
    });
    expect(r.sameFamily).toBe(true);
  });
  test("different vendors are not", () => expect(run().sameFamily).toBe(false));
  test("an empty model is unknown", () => {
    const r = run({ reviewer: { runId: "ws_r" as RunId, model: "", harness: "cc", placement: "cloud" } });
    expect(r.sameFamily).toBe("unknown");
  });
  test("the same run ID is refused", () => {
    const out = fromReviewer(
      input({ reviewer: { runId: "ws_w" as RunId, model: "gpt-5", harness: "c", placement: "cloud" } }),
    );
    expect(out).toEqual({ ok: false, refusal: "same_run" });
  });
  test("finding text is absent from the draft", () => {
    const report = merge(
      { ...NONE, nit: 1, items: [{ severity: "nit", path: "a.ts", line: 1 }] },
      { summary: "SENTINEL_TEXT" },
    );
    expect(JSON.stringify(run({ report }).findings)).not.toContain("SENTINEL_TEXT");
  });
});
