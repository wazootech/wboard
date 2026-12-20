import type { RepoRef } from "@/core/scm/types.ts";

/** RepoDirectory maps a human locator such as `owner/repo` to a RepoRef and back. A RepoRef alone names no locator. */
export interface RepoDirectory {
  /** resolve returns the ref bound to the locator, or undefined when no such repository is visible. */
  resolve(locator: string): Promise<RepoRef | undefined>;
  /** locatorOf returns the locator a ref was resolved from, or undefined when this directory never resolved it. */
  locatorOf(ref: RepoRef): string | undefined;
}
