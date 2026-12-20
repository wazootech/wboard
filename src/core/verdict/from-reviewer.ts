import { familyOf, sameFamily, vendor } from "@/backend/review-policy/pairing.ts";
import { sha256Hex } from "@/core/log/hash.ts";
import { verdictContentHash } from "@/core/verdict/hash.ts";
import { agentProfileOf, type AgentProfileId, type VerdictId } from "@/core/verdict/ids.ts";
import type { Producer } from "@/core/verdict/producer.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { DEFAULT_REQUIREMENT } from "@/core/verdict/requirement.ts";
import { type ReviewerInput } from "@/core/verdict/reviewer-input.ts";
import { CHECKS_NAME, checksOf, statusOf } from "@/core/verdict/reviewer-status.ts";
import type { Evidence } from "@/core/verdict/types.ts";
import { validateVerdict, type VerdictRefusal } from "@/core/verdict/validate.ts";

/** FromReviewer is a validated draft, or the reason the adapter refused to make one. */
export type FromReviewer = { ok: true; record: VerdictRecord } | { ok: false; refusal: VerdictRefusal };

/** modelParts splits a model string into its vendor, family and a safe profile slug; each falls back to `unknown`. */
function modelParts(model: string): { vendor: string; family: string; slug: string } {
  const id = model.trim().toLowerCase().split("/").pop() ?? "";
  const slug = model
    .trim()
    .replace(/[^A-Za-z0-9_.-]/g, "_")
    .slice(0, 64);
  return { vendor: vendor(id) ?? "unknown", family: familyOf(id) ?? vendor(id) ?? "unknown", slug: slug || "unknown" };
}

/** profileOf is an agent profile for a run, with a reviewer's family forced to the writer's when sameFamily says so. */
function profileOf(role: string, model: string, harness: string, family?: string): [AgentProfileId, string] {
  const parts = modelParts(model);
  const fam = family ?? parts.family;
  return [agentProfileOf({ role, vendor: parts.vendor, family: fam, slug: parts.slug, harness }), fam];
}

/** coversOf is every changed path the reviewer saw whole; a cut diff keeps only the blocks before the cut. */
function coversOf({ changedPaths, coveredPaths, diffCut }: ReviewerInput["cover"]): string[] {
  const seen = new Set(coveredPaths);
  return [...new Set(diffCut ? changedPaths.filter((p) => seen.has(p)) : changedPaths)];
}

/** evidenceOf is the reviewer's grade 2 entry, plus a grade 4 CI entry only when the checks hold. */
function evidenceOf(input: ReviewerInput, outputHash: string): Evidence[] {
  const review: Evidence = {
    kind: "review",
    pointer: `${input.reviewer.runId}:${outputHash}`,
    grade: 2,
    stoppedAt: "read the diff; did not run code",
  };
  if (input.ci !== "green") return [review];
  return [review, { kind: "ci", pointer: `ci:${input.review.head}`, grade: 4, checks: [CHECKS_NAME] }];
}

/** producerOf is the reviewer run as the verdict's producer. */
function producerOf(input: ReviewerInput, profile: AgentProfileId, family: string, outputHash: string): Producer {
  const { reviewer, writer } = input;
  return {
    kind: "reviewer_run",
    agentProfile: profile,
    personProfile: writer.personProfile,
    runId: reviewer.runId,
    placement: reviewer.placement,
    family,
    harness: reviewer.harness,
    outputHash,
  };
}

/**
 * fromReviewer turns what a reviewer reported into a verdict record and validates it. It records metadata only: no
 * finding text. Nothing calls it yet; the recording slice does.
 */
export function fromReviewer(input: ReviewerInput): FromReviewer {
  const { report, review, writer, reviewer } = input;
  const same =
    writer.model.trim() === "" || reviewer.model.trim() === "" ? "unknown" : sameFamily(writer.model, reviewer.model);
  const [author, authorFamily] = profileOf("writer", writer.model, writer.harness);
  const [verifier, family] = profileOf(
    "reviewer",
    reviewer.model,
    reviewer.harness,
    same === true ? authorFamily : undefined,
  );
  const outputHash = report.outputHash ?? `line:${sha256Hex(`${report.verdict}\n${report.summary}`)}`;
  const { status, inconclusiveReason } = statusOf(report, input.ci);
  const found = report.findings;
  const draft: VerdictRecord = {
    id: "vrd_" as VerdictId,
    org: input.workItem.split("/")[0] ?? "",
    workItem: input.workItem,
    pullRequest: review.pullRequest,
    patchIdentity: review.patchIdentity,
    headSha: review.head,
    baseSha: review.baseSha,
    definitionHash: input.definitionHash,
    checkpointId: input.checkpointId,
    delegationId: input.delegationId,
    authorRunId: writer.runId,
    authorAgentProfile: author,
    authorPersonProfile: writer.personProfile,
    verifier: producerOf(input, verifier, family, outputHash),
    sameFamily: same,
    status,
    ...(inconclusiveReason ? { inconclusiveReason } : {}),
    findings: (found?.items ?? []).map(({ severity, path, line }) => ({ severity, path, line })),
    findingTotals: { blocking: found?.blocking ?? 0, minor: found?.minor ?? 0, nit: found?.nit ?? 0 },
    checks: checksOf(input.ci, report, input.cover.issueCut),
    coverage: { covers: coversOf(input.cover), syncHash: review.syncHash, syncBase: review.syncBase },
    evidence: evidenceOf(input, outputHash),
    requirement: DEFAULT_REQUIREMENT,
    recordedAt: input.now,
  };
  const context = { definitionHash: input.definitionHash, sourceHashes: [], envelopeHashes: [] };
  const refusal = validateVerdict(draft, context);
  if (refusal) return { ok: false, refusal };
  return { ok: true, record: { ...draft, id: `vrd_${verdictContentHash(draft)}` } };
}
