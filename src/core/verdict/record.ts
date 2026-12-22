import type { ProfileId } from "@/core/profile.ts";
import type { ChangeRef, WorkItemRef } from "@/core/scm/types.ts";
import type { AgentProfileId, RunId, VerdictId } from "@/core/verdict/ids.ts";
import type { FindingTotals } from "@/core/verdict/finding-meta.ts";
import type { Producer } from "@/core/verdict/producer.ts";
import type {
  Coverage,
  Evidence,
  Finding,
  InconclusiveReason,
  NamedCheck,
  Requirement,
  VerdictStatus,
} from "@/core/verdict/types.ts";

/** PatchBinding ties a verdict to a patch. Head and base are display evidence only. */
export interface PatchBinding {
  /** `wbdiff-v1:sha256:<hex>`; null means no identity, which matches nothing. */
  patchIdentity: string | null;
  headSha: string;
  baseSha: string;
  gitPatchId?: string;
}

/** DefinitionBinding holds the resolved definition hash, never a source or envelope hash. */
export interface DefinitionBinding {
  /** Null only while the definition is unstamped. */
  definitionHash: string | null;
}

/** SealBinding names the checkpoint seal. */
export interface SealBinding {
  /** Null means provisional: the verdict authorizes no merge. */
  checkpointId: string | null;
}

/** Supersession links records; a carry or a correction is a new record that supersedes the old one. */
export interface Supersession {
  supersedes?: VerdictId;
  carry?: { fromVerdict: VerdictId; oldHead: string; newHead: string; oldBase: string; newBase: string };
}

/** VerdictRecord is one append-only verdict. No code path edits or deletes one. Metadata only: no finding text. */
export interface VerdictRecord extends PatchBinding, DefinitionBinding, SealBinding, Supersession {
  id: VerdictId;
  org: string;
  /** `owner/repo#n` */
  workItem: string;
  pullRequest?: string;
  /** `workItem` by reference (#250). Hashed only when present. */
  workItemRef?: WorkItemRef;
  /** `pullRequest` by reference (#250). Hashed only when present. */
  changeRef?: ChangeRef;
  /** Null only for a legacy run. */
  delegationId: string | null;
  authorRunId: RunId;
  authorAgentProfile: AgentProfileId;
  authorPersonProfile: ProfileId;
  verifier: Producer;
  /** Only for a gate loosening; a later slice. */
  countersignerProfile?: ProfileId;
  sameFamily: boolean | "unknown";
  status: VerdictStatus;
  inconclusiveReason?: InconclusiveReason;
  /** At most 32; findingTotals counts them all. */
  findings: Finding[];
  findingTotals: FindingTotals;
  checks: NamedCheck[];
  coverage: Coverage;
  evidence: Evidence[];
  requirement: Requirement;
  recordedAt: number;
}
