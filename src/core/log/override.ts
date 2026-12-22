/** OVERRIDE_CATEGORIES is why a person may say they overrode the gate. The words they add are stored apart (#439). */
export const OVERRIDE_CATEGORIES = ["finding_wrong", "risk_accepted", "verified_by_hand", "urgent", "other"] as const;

/** OverrideCategory is one of OVERRIDE_CATEGORIES. */
export type OverrideCategory = (typeof OVERRIDE_CATEGORIES)[number];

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
  /** unreviewedHead is true when that head is not the one the gate's verdict was about. */
  unreviewedHead: boolean;
  /** at is when it was recorded, in ms. */
  at: number;
}

/** overrideApplies is true only for the head and patch an override names: a new push ends it. */
export const overrideApplies = (override: GateOverride, live: { headSha: string; patchIdentity: string }): boolean =>
  override.headSha === live.headSha && override.patchIdentity === live.patchIdentity;
