/** OVERRIDE_CATEGORIES is why a person may say they overrode the gate. The words they add are stored apart (#439). */
export const OVERRIDE_CATEGORIES = ["finding_wrong", "risk_accepted", "verified_by_hand", "urgent", "other"] as const;

/** OverrideCategory is one of OVERRIDE_CATEGORIES. */
export type OverrideCategory = (typeof OVERRIDE_CATEGORIES)[number];

/** Unreviewed says whether no verdict of the review was about a head; `unknown` when no reviewed head is stored. */
export type Unreviewed = boolean | "unknown";

/** unreviewedOf compares a live head with every head the review's verdicts were about. */
export const unreviewedOf = (headSha: string, reviewed: readonly string[]): Unreviewed =>
  reviewed.length === 0 ? "unknown" : !reviewed.includes(headSha);

/** GateOverride is a recorded override as a preview shows it. It never holds the reason text. */
export interface GateOverride {
  seq: number;
  /** decisionSeq is the `gate_decided` event it supersedes. */
  decisionSeq: number;
  /** by is the person's profile ID. */
  by: string;
  reasonCategory: OverrideCategory;
  headSha: string;
  patchIdentity: string;
  unreviewedHead: Unreviewed;
  /** at is when it was recorded, in ms. */
  at: number;
}

/** overrideApplies is true only for the head and patch an override names: a new push ends it. */
export const overrideApplies = (override: GateOverride, live: { headSha: string; patchIdentity: string }): boolean =>
  override.headSha === live.headSha && override.patchIdentity === live.patchIdentity;
