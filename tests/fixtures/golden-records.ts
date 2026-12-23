import { signatureOf, signingKey, termsHash } from "@/core/delegation/sign.ts";
import type { Delegation, DelegationTerms } from "@/core/delegation/types.ts";
import { eventHash } from "@/core/log/hash.ts";
import type { LogEvent } from "@/core/log/types.ts";
import { revocationKey, signRevocation } from "@/core/seal/revocation.ts";
import { signWaiver, type UnsignedWaiver, waiverKey } from "@/core/seal/waiver.ts";
import { contentHashOf } from "@/core/seal/hash.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import type { ChangeRef, RepoRef, WorkItemRef } from "@/core/scm/types.ts";
import { itemFields } from "@/core/scm/event-ref.ts";
import { createRepositoryTables } from "@/worker/repository-tables.ts";
import type { SpendSql } from "@/worker/spend.ts";
import { verdictContentHash } from "@/core/verdict/hash.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { ADA, termsFor } from "./delegation-fixture.ts";
import { scope, seal } from "./seal-fixtures.ts";

const SHA = (c: string) => c.repeat(40);
const HEX = (c: string) => c.repeat(64);
const PATCH = `wbdiff-v1:sha256:${HEX("a")}`;

export const REPO: RepoRef = {
  repo: "repo_11111111-2222-4333-8444-555555555555",
  binding: { provider: { kind: "github", instance: "github.com" }, id: "812345678" },
};
export const ITEM: WorkItemRef = { repo: REPO, kind: "issue", id: "7" };
export const CHANGE: ChangeRef = { repo: REPO, id: "9" };

/** registerGolden puts the golden repository in a registry, under the name its records give it. */
export function registerGolden(sql: SpendSql): void {
  createRepositoryTables(sql);
  const { kind, instance } = REPO.binding.provider;
  sql.exec("INSERT INTO repositories VALUES (?, 1, 1)", REPO.repo);
  sql.exec("INSERT INTO repository_bindings VALUES (?, ?, ?, ?, 1)", kind, instance, REPO.binding.id, REPO.repo);
  const name = "INSERT INTO repository_names VALUES (1, ?, ?, 'acme/app', 'acme/app', ?, 1, 1)";
  sql.exec(name, kind, instance, REPO.repo);
}

export function goldenEvent(refs: boolean): LogEvent {
  return {
    kind: "gate_overridden",
    actor: { kind: "human", profile_id: ADA, agent_profile_id: null },
    subject: {
      work_item: "acme/app#7",
      run_id: "ws_1",
      attempt_id: null,
      delegation_id: null,
      message_id: null,
      verdict_id: null,
      checkpoint_id: null,
      target_run_id: null,
      supersedes_seq: 3,
      ...(refs && itemFields(ITEM)),
    },
    terminal_code: null,
    failure_reason: null,
    activity: null,
    definition_hash: null,
    observed_at: 1000,
    detail: { reason_category: "urgent", head_sha: SHA("b"), patch_identity: PATCH },
    content_hashes: [],
    sensitive: null,
    schema_version: 1,
    org: "acme",
    seq: 4,
    id: "evt_4",
    run_seq: 2,
    recorded_at: 2000,
    sensitive_digest: null,
    prev_hash: HEX("0"),
    event_hash: "",
  };
}

export function goldenVerdict(refs: boolean): VerdictRecord {
  return {
    id: "vrd_1" as VerdictRecord["id"],
    org: "acme",
    workItem: "acme/app#7",
    pullRequest: "acme/app#9",
    delegationId: "dlg_1",
    patchIdentity: PATCH,
    headSha: SHA("b"),
    baseSha: SHA("c"),
    definitionHash: null,
    checkpointId: "seal_1",
    supersedes: "vrd_0" as VerdictRecord["id"],
    carry: {
      fromVerdict: "vrd_0" as VerdictRecord["id"],
      oldHead: SHA("d"),
      newHead: SHA("b"),
      oldBase: SHA("e"),
      newBase: SHA("c"),
    },
    authorRunId: "ws_1" as VerdictRecord["authorRunId"],
    authorAgentProfile: "writer:claude/code/opus" as VerdictRecord["authorAgentProfile"],
    authorPersonProfile: ADA,
    verifier: {
      kind: "reviewer_run",
      agentProfile: "reviewer:openai/codex/gpt" as VerdictRecord["authorAgentProfile"],
      personProfile: ADA,
      runId: "ws_2" as VerdictRecord["authorRunId"],
      placement: "cloud",
      family: "openai",
      harness: "codex",
      outputHash: HEX("f"),
    },
    sameFamily: false,
    status: "pass",
    findings: [],
    findingTotals: { blocking: 0, minor: 0, nit: 0 },
    checks: [{ name: "tests", status: "holds" }],
    coverage: { covers: ["a.ts"], syncHash: HEX("1"), syncBase: SHA("c") },
    evidence: [{ kind: "review", pointer: "ws_2", grade: 3 }],
    requirement: { minGrade: 1, coverage: "every_changed_path", negativeControlFor: [] },
    recordedAt: 3000,
    ...(refs && { workItemRef: ITEM, changeRef: CHANGE }),
  };
}

export function goldenSeal(refs: boolean): CheckpointSeal {
  const one = scope({ repository: "acme/app", ...(refs && { repositoryRef: REPO }) });
  return seal({ org: "acme", delegationId: "dlg_1", scopes: [one] });
}

export function goldenTerms(refs: boolean): DelegationTerms {
  return { ...termsFor("acme/app#7", 0), ...(refs && { workItemRef: ITEM }) };
}

export function goldenDelegation(refs: boolean): Pick<Delegation, "org" | "id" | "delegator" | "termsHash"> {
  return { org: "acme", id: "dlg_1", delegator: ADA, termsHash: termsHash(goldenTerms(refs)) };
}

export function goldenWaiver(refs: boolean): UnsignedWaiver {
  return {
    id: "waiver_00000000-0000-4000-8000-000000000001",
    org: "acme",
    runId: "ws_1",
    sealId: "seal_1",
    patchIdentity: PATCH,
    headSha: SHA("b"),
    scopes: ["acme/app"],
    supersedes: 4,
    waivedBy: ADA,
    reasonCategory: "other",
    why: "checked by hand",
    whySalt: "0123456789abcdef0123456789abcdef",
    signedAt: 5000,
    expiresAt: 6000,
    ...(refs && { scopeRefs: [REPO] }),
  };
}

export const KEY = "golden-secret";

export function goldenHashes(refs: boolean): Record<string, string> {
  return {
    event: eventHash(goldenEvent(refs)),
    verdict: verdictContentHash(goldenVerdict(refs)),
    seal: contentHashOf(goldenSeal(refs)),
    terms: termsHash(goldenTerms(refs)),
    delegationSignature: signatureOf(signingKey(KEY), goldenDelegation(refs)),
    waiverSignature: signWaiver(waiverKey(KEY), goldenWaiver(refs)).signature,
    revocationSignature: signRevocation(revocationKey(KEY), {
      id: "revocation_1",
      org: "acme",
      runId: "ws_1",
      waiverId: "waiver_00000000-0000-4000-8000-000000000001",
      withdrawnBy: ADA,
      signedAt: 7000,
    }).signature,
  };
}
