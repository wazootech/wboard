import { githubWords } from "@/core/scm/note.ts";
import type { GitHubAccess } from "@/backend/contract.ts";
import { isTransient } from "@/core/scm/transient.ts";
import type { Permissions } from "@/github/app-token.ts";
import type { WriteCapability } from "@/core/scm/capability.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import type { SourceWriter } from "@/core/scm/provider.ts";

/**
 * The Worker's GitHub write credentials (#158), per org. The merge secret `GITHUB_MERGE_TOKEN_<ORG>` never leaves the
 * adapter (see merge.ts). A fixer pushes with a token the wboard GitHub App mints for the task's repository alone
 * (#183): an hour long, with no rule bypass. `<ORG>` is the org's login in upper case, with every character but a
 * letter or a digit as `_`.
 */

/** MERGE_SECRET starts the name of the per-org secret the Worker merges with. */
export const MERGE_SECRET = "GITHUB_MERGE_TOKEN";

/** FIX_PERMISSIONS are what a fixer's App token may do: push its branch and update its pull request. */
export const FIX_PERMISSIONS: Permissions = { contents: "write", pull_requests: "write" };

/** FIX_CAPABILITIES are the four writes FIX_PERMISSIONS grant together, so asking for any one reports all four. */
const FIX_CAPABILITIES: WriteCapability[] = ["push_branch", "open_change", "update_change", "comment"];

/** orgSecret names an org's secret: the prefix, then the org's login in upper case with `_` for anything else. */
export const orgSecret = (prefix: string, org: string): string =>
  `${prefix}_${org.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;

/** AccessDeps are what minting a fix credential needs. Without `mint` (no App), every request is `not_granted`. */
export interface AccessDeps {
  /** org is the lower-case login the credential belongs to; another org's repository is `not_granted`. */
  org: string;
  directory: RepoDirectory;
  /** mint makes a fresh FIX_PERMISSIONS token for one repository of the org. */
  mint?: (repo: string) => Promise<GitHubAccess>;
}

/**
 * githubAccess mints a fixer's credential. Any of the four fix capabilities mints FIX_PERMISSIONS and reports all four;
 * `merge` or `assign` is `refused`. A transient failure to mint is thrown for the caller to retry; any other is
 * `unavailable`, with the reason and never the token.
 */
export function githubAccess(deps: AccessDeps): SourceWriter["access"] {
  return async (repo, capabilities) => {
    if (capabilities.includes("merge") || capabilities.includes("assign")) {
      return { ok: false, refusal: "refused", detail: "merge and assign credentials never leave the adapter" };
    }
    if (!capabilities.some((c) => FIX_CAPABILITIES.includes(c))) {
      return { ok: false, refusal: "refused", detail: "no write capability was asked for" };
    }
    const locator = deps.directory.locatorOf(repo);
    const [owner, name] = locator?.split("/") ?? [];
    if (!deps.mint || !name || owner !== deps.org.toLowerCase()) {
      return { ok: false, refusal: "not_granted", detail: "wboard has no fix credential for this repository" };
    }
    try {
      const access = await deps.mint(name);
      const value = { token: access.token, expiresAt: access.expiresAt ?? null, capabilities: [...FIX_CAPABILITIES] };
      return { ok: true, value, as: { account: "", handle: "wboard-fix" } };
    } catch (error) {
      if (isTransient(error)) throw error;
      const detail = githubWords(error);
      return { ok: false, refusal: "unavailable", detail };
    }
  };
}
