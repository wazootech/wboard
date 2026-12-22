import type { Producer } from "@/core/verdict/producer.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import type { Evidence, Finding } from "@/core/verdict/types.ts";

/** defined drops absent optionals, so a stored record has no undefined to lose in JSON. */
function defined<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

function cleanProducer(p: Producer): Producer {
  const { kind, agentProfile, personProfile, runId, placement, family, harness, outputHash } = p;
  return { kind, agentProfile, personProfile, runId, placement, family, harness, outputHash };
}

function cleanFinding(f: Finding): Finding {
  return defined({ severity: f.severity, path: f.path, line: f.line, textHash: f.textHash });
}

function cleanEvidence(e: Evidence): Evidence {
  const nc = e.negativeControl;
  return defined({
    kind: e.kind,
    pointer: e.pointer,
    grade: e.grade,
    stoppedAt: e.stoppedAt,
    negativeControl: nc ? { mutation: nc.mutation, observedFailure: nc.observedFailure } : undefined,
    checks: e.checks ? [...e.checks] : undefined,
    formal: e.formal ? Object.fromEntries(Object.entries(e.formal)) : undefined,
  });
}

/** cleanVerdict copies a record field by field, so a stray key, such as finding text, is never stored. */
export function cleanVerdict(r: VerdictRecord): VerdictRecord {
  const c = r.carry;
  const req = r.requirement;
  return defined({
    id: r.id,
    org: r.org,
    workItem: r.workItem,
    pullRequest: r.pullRequest,
    workItemRef: r.workItemRef,
    changeRef: r.changeRef,
    delegationId: r.delegationId,
    patchIdentity: r.patchIdentity,
    headSha: r.headSha,
    baseSha: r.baseSha,
    gitPatchId: r.gitPatchId,
    definitionHash: r.definitionHash,
    checkpointId: r.checkpointId,
    supersedes: r.supersedes,
    carry: c
      ? { fromVerdict: c.fromVerdict, oldHead: c.oldHead, newHead: c.newHead, oldBase: c.oldBase, newBase: c.newBase }
      : undefined,
    authorRunId: r.authorRunId,
    authorAgentProfile: r.authorAgentProfile,
    authorPersonProfile: r.authorPersonProfile,
    verifier: cleanProducer(r.verifier),
    countersignerProfile: r.countersignerProfile,
    sameFamily: r.sameFamily,
    status: r.status,
    inconclusiveReason: r.inconclusiveReason,
    findings: r.findings.map(cleanFinding),
    findingTotals: { blocking: r.findingTotals.blocking, minor: r.findingTotals.minor, nit: r.findingTotals.nit },
    checks: r.checks.map((x) => ({ name: x.name, status: x.status })),
    coverage: { covers: [...r.coverage.covers], syncHash: r.coverage.syncHash, syncBase: r.coverage.syncBase },
    evidence: r.evidence.map(cleanEvidence),
    requirement: {
      minGrade: req.minGrade,
      coverage: req.coverage === "every_changed_path" ? req.coverage : { paths: [...req.coverage.paths] },
      negativeControlFor: [...req.negativeControlFor],
    },
    recordedAt: r.recordedAt,
  });
}
