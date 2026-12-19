/** FindingSeverity orders findings: blocking above minor above nit. */
export type FindingSeverity = "blocking" | "minor" | "nit";

/** FindingMeta is what a record keeps of one finding: where and how bad, never what it said. */
export interface FindingMeta {
  severity: FindingSeverity;
  /** The repository path the finding names, when it names one. */
  path?: string;
  line?: number;
}

/** FindingTotals counts every finding, because a record lists only the first 32. */
export interface FindingTotals {
  blocking: number;
  minor: number;
  nit: number;
}
