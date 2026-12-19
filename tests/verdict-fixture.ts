import type { ProfileId } from "@/core/profile.ts";
import { agentProfileOf, type RunId, type VerdictId } from "@/core/verdict/ids.ts";
import type { Producer } from "@/core/verdict/producer.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { DEFAULT_REQUIREMENT } from "@/core/verdict/requirement.ts";
import type { ValidationContext } from "@/core/verdict/validate.ts";

const WRITER = agentProfileOf({ role: "writer", vendor: "anthropic", family: "claude", slug: "opus", harness: "cc" });
const REVIEWER = agentProfileOf({
  role: "reviewer",
  vendor: "anthropic",
  family: "claude",
  slug: "opus",
  harness: "cc",
});

/** producer is a registered reviewer run. */
export function producer(over: Partial<Producer> = {}): Producer {
  return {
    kind: "reviewer_run",
    agentProfile: REVIEWER,
    personProfile: "prof_a" as ProfileId,
    runId: "ws_rev" as RunId,
    placement: "cloud",
    family: "claude",
    harness: "cc",
    outputHash: "o".repeat(64),
    ...over,
  };
}

/** record is a valid passing verdict; the same person authored and verified it, in distinct runs. */
export function record(over: Partial<VerdictRecord> = {}): VerdictRecord {
  return {
    id: "vrd_1" as VerdictId,
    org: "wazootech",
    workItem: "wazootech/wboard#1",
    patchIdentity: "wbdiff-v1:sha256:abc",
    headSha: "h",
    baseSha: "b",
    definitionHash: null,
    checkpointId: null,
    delegationId: null,
    authorRunId: "ws_author" as RunId,
    authorAgentProfile: WRITER,
    authorPersonProfile: "prof_a" as ProfileId,
    verifier: producer(),
    sameFamily: true,
    status: "pass",
    findings: [],
    findingTotals: { blocking: 0, minor: 0, nit: 0 },
    checks: [{ name: "ci", status: "holds" }],
    coverage: { covers: ["a.ts"], syncHash: "s", syncBase: "b" },
    evidence: [{ kind: "review", pointer: "ws_rev", grade: 2, stoppedAt: "read the diff", checks: ["ci"] }],
    requirement: DEFAULT_REQUIREMENT,
    recordedAt: 1,
    ...over,
  };
}

/** context is an unstamped delegation. */
export const CONTEXT: ValidationContext = { definitionHash: null, sourceHashes: ["src1"], envelopeHashes: ["env1"] };
