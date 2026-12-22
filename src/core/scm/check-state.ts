/**
 * CheckState is a commit's checks: all passed, some still running or missing, one failed, or unavailable: cancelled,
 * or none at all, which is neither green nor a failure (checks_unavailable).
 */
export type CheckState = "green" | "pending" | "red" | "unavailable";

/** ChecksUnreadable is a check list the provider cut short or gave in an unknown shape: unknown, never green. */
export class ChecksUnreadable extends Error {
  constructor() {
    super("wboard could not read every check");
  }
}
