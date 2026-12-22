import { describe, expect, test } from "bun:test";
import { DEFAULT_REVIEW_POLICY, type ReviewPolicy } from "@/backend/review-policy/policy.ts";
import { gateVerdict, type VerdictFacts } from "@/core/verdict/gate.ts";
import type { AgentProfileId, RunId } from "@/core/verdict/ids.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { NOTES_UNKNOWN } from "@/core/verdict/reviewer-status.ts";
import { syncHashOf } from "@/core/verdict/sync-hash.ts";
import { CONTEXT, producer, record } from "./verdict-fixture.ts";

const IDENTITY = "wbdiff-v1:sha256:abc";
const files = [{ path: "src/core/board.ts", sha: "s1" }];
const open: ReviewPolicy = { ...DEFAULT_REVIEW_POLICY, autoMerge: true, deploys: true, publishes: true };

const verdict = (over: Partial<VerdictRecord> = {}): VerdictRecord =>
  record({
    checkpointId: "seal_1",
    coverage: { covers: ["src/core/board.ts"], syncHash: syncHashOf(files), syncBase: "b" },
    ...over,
  });

const facts = (over: Partial<VerdictFacts> = {}): VerdictFacts => ({
  ciGreen: true,
  requiredChecks: 1,
  mergeable: true,
  paths: ["src/core/board.ts"],
  versionBump: false,
  deploys: false,
  round: 1,
  head: "a".repeat(40),
  truncated: false,
  settlement: { state: "evidence_settled", unsettled: [], bound: true },
  seal: { id: "seal_1", patchIdentity: IDENTITY },
  patchIdentity: IDENTITY,
  definitionHash: null,
  live: { identity: IDENTITY, paths: ["src/core/board.ts"], files, baseTip: "b", baseChanges: undefined },
  context: CONTEXT,
  now: 100,
  ...over,
});

const human = (code: string) => ({ outcome: "human", reason: expect.stringContaining(code) });

describe("gateVerdict, the verdict's own conditions", () => {
  test("a pass whose checks do not all hold never merges, but findings still reach the writer (#326)", () => {
    const check = (status: "holds" | "broken" | "not_checked") => ({ name: "required_checks", status });
    const bare = { evidence: [] };
    for (const [checks, code] of [
      [[check("not_checked")], "checks_unavailable"],
      [[], "checks_unavailable"],
    ] as const) {
      const result = gateVerdict(verdict({ ...bare, checks: [...checks] }), facts(), open);
      expect(result).toMatchObject({ ...human(code), failureReason: "checks_unavailable" });
    }
    // A cut issue is not something waiting for CI can clear, so it is not reported as unavailable checks.
    const cut = [check("holds"), { name: "scope_not_checked", status: "not_checked" as const }];
    const partly = gateVerdict(verdict({ ...bare, checks: cut }), facts(), open);
    expect(partly).toMatchObject(human("did not check scope_not_checked"));
    expect(partly.failureReason).toBeUndefined();
    const broken = verdict({ ...bare, status: "pass_with_notes", checks: [check("broken")] });
    expect(gateVerdict(broken, facts(), open)).toMatchObject(human("checks_failed"));
    const fail = verdict({ ...bare, status: "fail", checks: [check("not_checked")] });
    expect(gateVerdict(fail, facts(), open).outcome).toBe("iterate");
  });

  test("no identity on either side is no match, for a fixer or a merge", () => {
    const none = verdict({ patchIdentity: null, status: "fail" });
    const moved = facts({ patchIdentity: null, head: "f".repeat(40) });
    expect(gateVerdict(none, moved, open)).toMatchObject(human("the patch changed"));
    const passed = gateVerdict(verdict({ patchIdentity: null }), facts({ patchIdentity: null }), open);
    expect(passed).toMatchObject(human("has no identity to compare"));
  });

  test("a waiver never settles a provisional verdict beside settled evidence", () => {
    const waiver = {
      repositories: ["o/r"],
      patchIdentity: IDENTITY,
      reason: "checked by hand",
      approver: "prof_1",
      expiresAt: 200,
    };
    const result = gateVerdict(verdict({ checkpointId: null }), facts({ seal: undefined, waiver }), open);
    expect(result).toMatchObject(human("provisional"));
  });

  test("a pass with every other condition green merges", () => {
    expect(gateVerdict(verdict(), facts(), open)).toMatchObject({ outcome: "merge", definition: "unstamped" });
  });

  test("a verdict with everything green but one condition is stopped, for each condition", () => {
    const cases: [string, VerdictRecord, VerdictFacts, string][] = [
      ["checkpoint", verdict({ checkpointId: null }), facts(), "evidence_unsettled"],
      [
        "seal",
        verdict(),
        facts({ settlement: { state: "pending", unsettled: [], bound: true } }),
        "evidence_unsettled",
      ],
      ["identity", verdict(), facts({ patchIdentity: "wbdiff-v1:sha256:other" }), "verdict_stale"],
      ["no verdict identity", verdict({ patchIdentity: null }), facts(), "verdict_stale"],
      ["no live identity", verdict(), facts({ patchIdentity: null }), "verdict_stale"],
      ["definition", verdict({ definitionHash: "d" }), facts(), "definition_stale"],
      ["live definition", verdict(), facts({ definitionHash: "d" }), "definition_stale"],
      ["mismatched definition", verdict({ definitionHash: "d" }), facts({ definitionHash: "e" }), "definition_stale"],
      [
        "coverage",
        verdict(),
        facts({ live: { ...facts().live, files: [{ ...files[0], sha: "s2" }] } }),
        "coverage_stale",
      ],
      ["same run", verdict({ authorRunId: "ws_rev" as RunId }), facts(), "invalid_verdict"],
      ["same agent", verdict({ authorAgentProfile: producer().agentProfile }), facts(), "invalid_verdict"],
      ["classifier with person", verdict({ verifier: producer({ kind: "classifier" }) }), facts(), "invalid_verdict"],
      [
        "unregistered",
        verdict({ verifier: producer({ agentProfile: "x:y" as AgentProfileId }) }),
        facts(),
        "invalid_verdict",
      ],
    ];
    for (const [name, v, f, code] of cases) {
      expect([name, gateVerdict(v, f, open)]).toEqual([name, expect.objectContaining(human(code))]);
    }
  });

  test("a test-only diff change blocks: the identity differs", () => {
    expect(gateVerdict(verdict(), facts({ patchIdentity: "wbdiff-v1:sha256:tests" }), open)).toMatchObject(
      human("verdict_stale: the patch changed since the review"),
    );
  });

  test("definition: both null passes, a matching hash passes as matched", () => {
    expect(gateVerdict(verdict(), facts(), open).definition).toBe("unstamped");
    const ctx = { ...CONTEXT, definitionHash: "d" };
    const result = gateVerdict(verdict({ definitionHash: "d" }), facts({ definitionHash: "d", context: ctx }), open);
    expect(result).toMatchObject({ outcome: "merge", definition: "matched" });
  });

  test("definition and evidence failures carry their failure reasons", () => {
    expect(gateVerdict(verdict(), facts({ definitionHash: "d" }), open).failureReason).toBe("definition_stale");
    expect(gateVerdict(verdict({ checkpointId: null }), facts(), open).failureReason).toBe("evidence_unsettled");
  });

  test("sameFamily is passed through and never blocks", () => {
    expect(gateVerdict(verdict({ sameFamily: "unknown" }), facts(), open)).toMatchObject({
      outcome: "merge",
      sameFamily: "unknown",
    });
  });
});

describe("gateVerdict, the seal", () => {
  const unsettled = (unsettled: string[]) => ({ state: "evidence_settled" as const, unsettled, bound: true });
  const waiver = { repositories: ["a/b", "c/d"], patchIdentity: IDENTITY, reason: "r", approver: "p", expiresAt: 200 };

  test("an unsettled seal blocks and names the repository", () => {
    const result = gateVerdict(verdict(), facts({ settlement: unsettled(["a/b"]) }), open);
    expect(result.outcome).toBe("human");
    expect(result.reason).toBe("evidence_unsettled: the seal is not settled (a/b)");
  });

  test("a valid waiver unblocks; one scope of two uncovered still blocks", () => {
    const f = (over: Partial<VerdictFacts>) => facts({ settlement: unsettled(["a/b", "c/d"]), ...over });
    expect(gateVerdict(verdict(), f({ waiver }), open).outcome).toBe("merge");
    const partial = { ...waiver, repositories: ["a/b"] };
    expect(gateVerdict(verdict(), f({ waiver: partial }), open)).toMatchObject(human("c/d"));
  });

  test("a waiver that is expired, at another patch, or missing a reason or approver blocks", () => {
    const f = (w: Partial<typeof waiver>) => facts({ settlement: unsettled(["a/b"]), waiver: { ...waiver, ...w } });
    for (const bad of [{ expiresAt: 100 }, { patchIdentity: "x" }, { reason: "" }, { approver: "" }]) {
      expect(gateVerdict(verdict(), f(bad), open).outcome).toBe("human");
    }
  });

  test("a waiver cannot excuse an unknown or absent seal", () => {
    const none = { state: "not_applicable" as const, unsettled: [], bound: false };
    expect(gateVerdict(verdict(), facts({ settlement: none, waiver }), open).outcome).toBe("human");
    expect(gateVerdict(verdict(), facts({ settlement: undefined, waiver }), open).outcome).toBe("human");
    const listed = { state: "not_applicable" as const, unsettled: ["a/b"], bound: false };
    expect(gateVerdict(verdict(), facts({ settlement: listed, waiver }), open).outcome).toBe("human");
  });

  test("refusals say exactly why", () => {
    const reason = (v: VerdictRecord, f: Partial<VerdictFacts>) => gateVerdict(v, facts(f), open).reason;
    const provisional = "evidence_unsettled: the verdict is provisional, with no checkpoint seal";
    expect(reason(verdict({ checkpointId: null }), {})).toBe(provisional);
    const pending = { state: "pending" as const, unsettled: [], bound: true };
    expect(reason(verdict(), { settlement: pending, waiver })).toBe("evidence_unsettled: the seal is not settled");
    expect(reason(verdict(), { settlement: undefined })).toBe("evidence_unsettled: the seal is not settled");
    const two = { state: "evidence_settled" as const, unsettled: ["a/b", "c/d"], bound: true };
    expect(reason(verdict(), { settlement: two })).toBe("evidence_unsettled: the seal is not settled (a/b, c/d)");
  });

  test("two null patch identities match nothing", () => {
    expect(gateVerdict(verdict({ patchIdentity: null }), facts({ patchIdentity: null }), open)).toMatchObject({
      outcome: "human",
    });
  });
});

describe("gateVerdict, status", () => {
  const notes = (totals: Partial<VerdictRecord["findingTotals"]>) =>
    verdict({ status: "pass_with_notes", findingTotals: { blocking: 0, minor: 0, nit: 1, ...totals } });

  test("notes at nit merge with notes; above nit iterate", () => {
    const merged = gateVerdict(notes({}), facts(), open);
    expect(merged.outcome).toBe("merge");
    expect(merged.reason).toContain("with notes");
    expect(gateVerdict(notes({ minor: 1 }), facts(), open).outcome).toBe("iterate");
  });

  test("notes above nit at the round cap go to a person", () => {
    expect(gateVerdict(notes({ minor: 1 }), facts({ round: 2 }), open).outcome).toBe("human");
  });

  test("fail iterates; inconclusive goes to a person", () => {
    expect(gateVerdict(verdict({ status: "fail" }), facts(), open).outcome).toBe("iterate");
    const inconclusive = verdict({ status: "inconclusive", inconclusiveReason: "needs_person" });
    expect(gateVerdict(inconclusive, facts(), open).outcome).toBe("human");
  });

  test("notes unknown iterate, as the adapter encodes them: zero totals and a notes_unknown check", () => {
    const unknown = verdict({
      status: "pass_with_notes",
      findingTotals: { blocking: 0, minor: 0, nit: 0 },
      checks: [...verdict().checks, { name: NOTES_UNKNOWN, status: "not_checked" }],
    });
    expect(gateVerdict(unknown, facts(), open)).toMatchObject({ outcome: "iterate" });
  });

  test("totals missing altogether are a malformed record and go to a person", () => {
    const odd = verdict({ status: "pass_with_notes", findingTotals: undefined as never });
    expect(gateVerdict(odd, facts(), open).outcome).toBe("human");
  });

  test("a refusal still shows sameFamily, and definition once its check passed", () => {
    const seal = gateVerdict(verdict(), facts({ settlement: undefined }), open);
    expect(seal).toMatchObject({ outcome: "human", sameFamily: verdict().sameFamily, definition: "unstamped" });
    const stale = gateVerdict(verdict({ definitionHash: "d" }), facts(), open);
    expect(stale.definition).toBeUndefined();
  });

  test("a live state read from another patch goes to a person", () => {
    const other = facts({ live: { ...facts().live, identity: "wbdiff-v1:sha256:other" } });
    expect(gateVerdict(verdict(), other, open)).toMatchObject(human("verdict_stale"));
    const paths = facts({ live: { ...facts().live, paths: ["src/other.ts"] } });
    expect(gateVerdict(verdict(), paths, open)).toMatchObject(human("verdict_stale"));
  });

  test("each stale reason has its own text", () => {
    const live = facts().live;
    const reason = (l: Partial<typeof live>) => gateVerdict(verdict(), facts({ live: { ...live, ...l } }), open).reason;
    expect(reason({ baseTip: "moved" })).toBe("base_unreadable: the base branch changes could not be read");
    expect(reason({ baseTip: "moved", baseChanges: { paths: ["src/core/board.ts"], cut: false } })).toStartWith(
      "base_touched: ",
    );
    const wide = facts({ paths: ["src/core/board.ts", "src/other.ts"] });
    const extra = [...files, { path: "src/other.ts", sha: "s9" }];
    const uncovered = { ...live, paths: wide.paths, files: extra };
    expect(gateVerdict(verdict(), { ...wide, live: uncovered }, open).reason).toStartWith("uncovered_path: ");
  });

  test("the seal must be the verdict's, at the verdict's patch; a rebase that keeps the identity merges", () => {
    const refused = "evidence_unsettled: the settlement is not this verdict's seal at this patch";
    const run = (f: Partial<VerdictFacts>) => gateVerdict(verdict(), facts(f), open);
    for (const seal of [undefined, { id: "seal_2", patchIdentity: IDENTITY }, { id: "seal_1", patchIdentity: "x" }]) {
      expect(run({ seal })).toMatchObject({ outcome: "human", reason: refused, failureReason: "evidence_unsettled" });
    }
    expect(run({ seal: { id: "seal_1", patchIdentity: null } }).reason).toBe(refused);
    const unbound = { state: "evidence_settled" as const, unsettled: [], bound: false };
    expect(run({ settlement: unbound })).toMatchObject({ outcome: "merge" });
  });

  test("refusals after the definition check show the definition", () => {
    const other = facts({ live: { ...facts().live, identity: "wbdiff-v1:sha256:other" } });
    expect(gateVerdict(verdict(), other, open).definition).toBe("unstamped");
  });

  test("a waiver with an undefined reason or approver does not settle the seal", () => {
    const w = { repositories: ["a/b"], patchIdentity: IDENTITY, reason: "r", approver: "p", expiresAt: 200 };
    const settlement = { state: "evidence_settled" as const, unsettled: ["a/b"], bound: true };
    for (const bad of [{ reason: undefined }, { approver: undefined }]) {
      const waiver = { ...w, ...bad } as never;
      expect(gateVerdict(verdict(), facts({ settlement, waiver }), open).outcome).toBe("human");
    }
  });
});

describe("gateVerdict, host verdicts and the existing gate", () => {
  const host = (over: Partial<VerdictRecord> = {}) => verdict({ verifier: producer({ placement: "local" }), ...over });

  test("a host pass goes to a person, and so does one with the merge credential removed", () => {
    expect(gateVerdict(host(), facts(), open)).toMatchObject(human("advisory"));
    expect(gateVerdict(host(), facts(), { ...open, autoMerge: false }).outcome).toBe("human");
  });

  test("the structural guard alone stops a host-less pass", () => {
    expect(gateVerdict(verdict(), facts(), { ...open, autoMerge: false }).outcome).toBe("human");
  });

  test("a host fail still iterates", () => {
    expect(gateVerdict(host({ status: "fail" }), facts(), open).outcome).toBe("iterate");
  });

  test("always-human paths, file modes and red CI still stop a pass, each for its own reason", () => {
    const af = [{ path: "AGENTS.md", sha: "s1" }];
    const covered = verdict({ coverage: { covers: ["AGENTS.md"], syncHash: syncHashOf(af), syncBase: "b" } });
    const agents = facts({ paths: ["AGENTS.md"], live: { ...facts().live, paths: ["AGENTS.md"], files: af } });
    expect(gateVerdict(covered, agents, open)).toMatchObject({
      outcome: "human",
      reason: "AGENTS.md always needs a person",
    });
    expect(gateVerdict(verdict(), facts({ modeProblem: "symlink" }), open)).toMatchObject({
      outcome: "human",
      reason: "symlink",
    });
    expect(gateVerdict(verdict(), facts({ ciGreen: false }), open)).toMatchObject({
      outcome: "human",
      reason: expect.stringContaining("CI is not green"),
    });
  });

  test("a malformed record goes to a person instead of throwing", () => {
    expect(gateVerdict(undefined as never, facts(), open).outcome).toBe("human");
    const noVerifier = gateVerdict({ ...verdict(), verifier: undefined } as never, facts(), open);
    expect(noVerifier.outcome).toBe("human");
    expect(gateVerdict(undefined as never, facts(), open).reason).toBe("the gate could not read the verdict");
  });

  test("a verdict is required by type", () => {
    // @ts-expect-error a verdict is required
    gateVerdict(undefined, facts(), open);
  });

  test("with notes marks only a merge", () => {
    const nit = verdict({ status: "pass_with_notes", findingTotals: { blocking: 0, minor: 0, nit: 1 } });
    expect(gateVerdict(nit, facts({ ciGreen: false }), open).reason).not.toContain("with notes");
  });
});
