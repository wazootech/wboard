import type { FindingMeta } from "@/core/verdict/finding-meta.ts";

/** VerdictStatus is the producer's judgment of the patch. It is not a routing decision. */
export type VerdictStatus = "pass" | "pass_with_notes" | "fail" | "inconclusive";

/** CheckStatus is three-valued. not_checked never reads, renders or counts as holds. */
export type CheckStatus = "holds" | "broken" | "not_checked";

/** InconclusiveReason says why a verdict could not decide. */
export type InconclusiveReason =
  | "evidence_below_required_grade"
  | "negative_control_missing"
  | "spread_exceeds_effect"
  | "limiter_unnamed"
  | "coverage_stale"
  | "verifier_unavailable"
  | "scope_not_checked"
  | "needs_person";

/** EvidenceGrade: 1 said so, 2 pointed at the line, 3 showed the bad case cannot reach, 4 ran the real code, 5 reproduced it live. */
export type EvidenceGrade = 1 | 2 | 3 | 4 | 5;

/** EvidenceKind says what an entry is; formal is recorded but not required in v1. */
export type EvidenceKind = "review" | "ci" | "live_run" | "test" | "measurement" | "formal" | "human";

/** NegativeControl shows a check failing on a broken variant of what it guards. Both fields are pointers or hashes. */
export interface NegativeControl {
  mutation: string;
  observedFailure: string;
}

/** Evidence is one typed entry. */
export interface Evidence {
  kind: EvidenceKind;
  /** An ID or a content hash, never a body. */
  pointer: string;
  grade: EvidenceGrade;
  /** Where checking stopped, in one short line with no body text. */
  stoppedAt?: string;
  negativeControl?: NegativeControl;
  /** Names of the checks this entry vouches for as holding. */
  checks?: string[];
  /** Reserved for formal evidence (trust class and the like); unused in v1. */
  formal?: Record<string, string>;
}

/** NamedCheck is one check the verdict relies on, with its three-valued status. */
export interface NamedCheck {
  name: string;
  status: CheckStatus;
}

/** Coverage is what the verdict judged and the content it judged it at. */
export interface Coverage {
  covers: string[];
  /** SHA-256 over the sorted (path, head blob SHA) pairs of the covered paths. */
  syncHash: string;
  /** The base-branch tip at verdict time, for base-side staleness. */
  syncBase: string;
}

/** Finding is a finding's metadata plus, where the producer kept the text, a salted hash of it. */
export interface Finding extends FindingMeta {
  /** Set only where the producer keeps the text with a salt; cloud reviewer text is not kept. */
  textHash?: string;
}

/** Requirement is what a delegation asks of a verdict; the defaults sit in requirement.ts. */
export interface Requirement {
  minGrade: EvidenceGrade;
  coverage: "every_changed_path" | { paths: string[] };
  /** Names of checks that need evidence with a negative control. */
  negativeControlFor: string[];
}
