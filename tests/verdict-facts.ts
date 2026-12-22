import { DEFAULT_REVIEW_POLICY, type ReviewPolicy } from "@/backend/review-policy/policy.ts";
import type { VerdictFacts } from "@/core/verdict/gate.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { syncHashOf } from "@/core/verdict/sync-hash.ts";
import { CONTEXT, record } from "./verdict-fixture.ts";

/** IDENTITY is the gate tests' patch identity. */
export const IDENTITY = "wbdiff-v1:sha256:abc";
/** files is the gate tests' covered file. */
export const files = [{ path: "src/core/board.ts", sha: "s1" }];
/** open is the gate tests' policy that allows every merge. */
export const open: ReviewPolicy = { ...DEFAULT_REVIEW_POLICY, autoMerge: true, deploys: true, publishes: true };

/** verdict is the gate tests' passing record. */
export const verdict = (over: Partial<VerdictRecord> = {}): VerdictRecord =>
  record({
    checkpointId: "seal_1",
    coverage: { covers: ["src/core/board.ts"], syncHash: syncHashOf(files), syncBase: "b" },
    ...over,
  });

/** facts is the gate tests' live facts that record holds at. */
export const facts = (over: Partial<VerdictFacts> = {}): VerdictFacts => ({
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
