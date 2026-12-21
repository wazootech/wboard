import { describe, expect, test } from "bun:test";
import { gate, type PullFacts } from "@/backend/review-policy/gate.ts";
import { DEFAULT_REVIEW_POLICY } from "@/backend/review-policy/policy.ts";
import { settlementFor } from "@/core/seal/gate-input.ts";
import {
  MAX_WHY,
  signWaiver,
  toSealWaiver,
  type UnsignedWaiver,
  verifiedWaiver,
  waiverKey,
  waiverProblem,
} from "@/core/seal/waiver.ts";
import { gateVerdict, type VerdictFacts } from "@/core/verdict/gate.ts";
import { syncHashOf } from "@/core/verdict/sync-hash.ts";
import { CONTEXT, record } from "./verdict-fixture.ts";

const KEY = waiverKey("test-secret");
const NOW = 1_000_000;
const IDENTITY = "wbdiff-v1:sha256:aa";
const HEAD = "a".repeat(40);
const open = { ...DEFAULT_REVIEW_POLICY, autoMerge: true, deploys: true, publishes: true };

const signed = (over: Partial<UnsignedWaiver> = {}) =>
  signWaiver(KEY, {
    id: "waiver_11111111-2222-3333-4444-555555555555",
    org: "acme",
    runId: "ws_1",
    sealId: null,
    patchIdentity: IDENTITY,
    headSha: HEAD,
    scopes: ["o/r"],
    supersedes: 0,
    waivedBy: "prof_00000000-0000-0000-0000-000000000001",
    reasonCategory: "other",
    why: "checked by hand",
    whySalt: "0123456789abcdef",
    signedAt: NOW,
    expiresAt: NOW + 1000,
    ...over,
  });

describe("waiver refusals", () => {
  test("why is 1 to 200 characters", () => {
    expect(waiverProblem(signed({ why: "" }), NOW)).toContain("why");
    expect(waiverProblem(signed({ why: "x".repeat(MAX_WHY + 1) }), NOW)).toContain("why");
    expect(waiverProblem(signed({ why: "x".repeat(MAX_WHY) }), NOW)).toBeUndefined();
  });

  test("scopes are named and the salt has 16 characters", () => {
    expect(waiverProblem(signed({ scopes: [] }), NOW)).toContain("scopes");
    expect(waiverProblem(signed({ whySalt: "0123456789abcde" }), NOW)).toContain("salt");
    expect(waiverProblem(signed({ whySalt: "0123456789abcdef" }), NOW)).toBeUndefined();
  });

  test("supersedes is a safe integer, 0 or more", () => {
    for (const supersedes of [0.5, -1, Number.MAX_SAFE_INTEGER + 1])
      expect(waiverProblem({ ...signed(), supersedes }, NOW)).toContain("sequence");
    expect(waiverProblem(signed({ supersedes: 7 }), NOW)).toBeUndefined();
  });

  test("a truncated or empty signature does not verify", () => {
    const w = signed();
    expect(verifiedWaiver(KEY, { ...w, signature: w.signature.slice(0, -1) })).toBe(false);
    expect(verifiedWaiver(KEY, { ...w, signature: "" })).toBe(false);
  });
});

const files = [{ path: "src/core/board.ts", sha: "s1" }];
const unsealed = record({
  checkpointId: null,
  patchIdentity: IDENTITY,
  coverage: { covers: ["src/core/board.ts"], syncHash: syncHashOf(files), syncBase: "b" },
});
const facts = (over: Partial<VerdictFacts> = {}): VerdictFacts => ({
  ciGreen: true,
  requiredChecks: 1,
  mergeable: true,
  paths: ["src/core/board.ts"],
  versionBump: false,
  deploys: false,
  round: 1,
  head: HEAD,
  truncated: false,
  settlement: { state: "not_applicable", unsettled: [], bound: false },
  patchIdentity: IDENTITY,
  definitionHash: null,
  live: { identity: IDENTITY, paths: ["src/core/board.ts"], files, baseTip: "b", baseChanges: undefined },
  context: CONTEXT,
  now: NOW,
  ...over,
});

/** both runs one run with no seal through the merge gate and the verdict gate at `now`. */
function both(now: number, over: Partial<PullFacts> = {}) {
  const w = signed();
  const settlement = settlementFor([], HEAD, now, { waivers: [w], patchIdentity: IDENTITY });
  const merge = gate("merge", { ...facts(), ...over, settlement }, open).outcome;
  const verdict = gateVerdict(unsealed, { ...facts({ waiver: toSealWaiver(w), now }), ...over }, open).outcome;
  return [merge, verdict];
}

describe("a run with no seal", () => {
  test("both gates accept a covering waiver, and refuse it from the instant it expires", () => {
    expect(both(NOW + 999)).toEqual(["merge", "merge"]);
    expect(both(NOW + 1000)).toEqual(["human", "human"]);
  });

  test("a waiver does not cover a failing check on either gate", () => {
    expect(both(NOW, { ciGreen: false })).toEqual(["human", "human"]);
  });

  test("a waiver does not pass through the unsealed branch when a seal is present", () => {
    const over = { waiver: toSealWaiver(signed()), seal: { id: "seal_1", patchIdentity: IDENTITY } };
    expect(gateVerdict(unsealed, facts(over), open).outcome).toBe("human");
  });

  test("the verdict gate still refuses no waiver, another patch, no scopes, or an unknown settlement", () => {
    const waiver = toSealWaiver(signed());
    for (const over of [
      {},
      { waiver: { ...waiver, patchIdentity: "wbdiff-v1:sha256:bb" } },
      { waiver: { ...waiver, repositories: [] } },
      { waiver, settlement: undefined },
    ])
      expect(gateVerdict(unsealed, facts(over), open).outcome).toBe("human");
  });
});
