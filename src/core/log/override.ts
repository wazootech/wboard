/** OVERRIDE_CATEGORIES is why a person may say they overrode the gate. The words they add are stored apart (#439). */
export const OVERRIDE_CATEGORIES = ["finding_wrong", "risk_accepted", "verified_by_hand", "urgent", "other"] as const;

/** OverrideCategory is one of OVERRIDE_CATEGORIES. */
export type OverrideCategory = (typeof OVERRIDE_CATEGORIES)[number];

/** Unreviewed says whether no verdict of the review was about a head; `unknown` when no reviewed head is stored. */
export type Unreviewed = boolean | "unknown";

/** unreviewedOf compares a live head with every head the review's verdicts were about. */
export const unreviewedOf = (headSha: string, reviewed: readonly string[]): Unreviewed =>
  reviewed.length === 0 ? "unknown" : !reviewed.includes(headSha);

/** MergedPull is a merge GitHub reports: its merge commit, and the account that merged, when GitHub names one. */
export interface MergedPull {
  sha: string;
  byId?: number;
}

/** MergeMark says an override was recorded after the merge: its commit, and whether the recorder's account made it. */
export interface MergeMark {
  sha: string;
  bySelf: boolean | "unknown";
}

/** mergeMarkOf compares account IDs, never logins: unknown when GitHub named no account. */
export const mergeMarkOf = ({ sha, byId }: MergedPull, userId: number): MergeMark => ({
  sha,
  bySelf: byId === undefined ? "unknown" : byId === userId,
});

/** UNCONFIRMED_MERGE is what wboard says when it asked GitHub to merge and could not learn whether it did. */
export const UNCONFIRMED_MERGE = "GitHub did not confirm the merge";

/** STOPPED_ACTING is what wboard says of a claim whose sync died, which may have merged first. */
export const STOPPED_ACTING = "wboard stopped while acting on the review";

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
  /** merge is set when it was recorded after the pull request was merged. */
  merge?: MergeMark;
  /** at is when it was recorded, in ms. */
  at: number;
}

/** overrideApplies is true only for the head and patch an override names: a new push ends it. */
export const overrideApplies = (override: GateOverride, live: { headSha: string; patchIdentity: string }): boolean =>
  override.headSha === live.headSha && override.patchIdentity === live.patchIdentity;
