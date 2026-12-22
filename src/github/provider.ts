import type { Config } from "@/config/types.ts";
import type { Fetch } from "@/core/fetch.ts";
import { CapabilityError } from "@/core/scm/capability.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import { unknownOf } from "@/core/scm/fact.ts";
import type { SourceProvider, SourceReader, SourceWriter } from "@/core/scm/provider.ts";
import { type AccessDeps, githubAccess } from "@/github/access.ts";
import { githubAssign } from "@/github/assign.ts";
import { githubChecksReader } from "@/github/checks.ts";
import { createGitHub } from "@/github/client.ts";
import { githubGateReader } from "@/github/gate-reader.ts";
import { githubListWorkItems, githubPollEvents, type ListDeps } from "@/github/list.ts";
import { githubMerge, type MergeDeps } from "@/github/merge.ts";
import { GITHUB_PROFILE } from "@/github/profile.ts";
import { githubReviewReader } from "@/github/review-read.ts";
import { githubReadActor } from "@/github/viewer.ts";

/**
 * GitHubProviderDeps binds one provider instance. Each credential is used only for its own calls: `token` for reads,
 * and each write its own.
 */
export interface GitHubProviderDeps {
  fetch: Fetch;
  directory: RepoDirectory;
  /** token reads GitHub; without it, reads are anonymous and the board lists nothing. */
  token?: string;
  /** config names the board's sources; without it, the board lists nothing. */
  config?: Config;
  /** assignToken is the credential that assigns. */
  assignToken?: string;
  /** merge is the org's merge credential. */
  merge?: Pick<MergeDeps, "org" | "token">;
  /** fix mints the org's fix credential. */
  fix?: Pick<AccessDeps, "org" | "mint">;
}

const NOT_GRANTED = { ok: false, refusal: "not_granted", detail: "wboard has no credential for this write" } as const;
const refused = async () => NOT_GRANTED;

/** listing returns the board's two reads; without a token and a config they refuse by name. */
function listing(deps: GitHubProviderDeps): Pick<SourceReader, "listWorkItems" | "pollEvents"> {
  const { token, config, directory, fetch } = deps;
  if (!token || !config) {
    const none = async (): Promise<never> => {
      throw new CapabilityError("work_items", "this provider was built without a token and a board config");
    };
    return { listWorkItems: none, pollEvents: none };
  }
  const list: ListDeps = { github: createGitHub(token, fetch), config, directory };
  return { listWorkItems: githubListWorkItems(list), pollEvents: githubPollEvents(list) };
}

function writer(deps: GitHubProviderDeps): SourceWriter {
  const { directory, fetch, assignToken, merge, fix } = deps;
  return {
    assign: assignToken ? githubAssign({ token: assignToken, directory, fetch }) : refused,
    merge: merge ? githubMerge({ ...merge, directory, fetch }) : refused,
    access: fix ? githubAccess({ ...fix, directory }) : refused,
  };
}

/** githubProvider composes GitHub's readers and writers into one SourceProvider. It adds no request of its own. */
export function githubProvider(deps: GitHubProviderDeps): SourceProvider {
  const { token, directory, fetch } = deps;
  const read = { fetch, directory, ...(token && { token }) };
  const actor = token ? githubReadActor(token, fetch) : async () => unknownOf<never>("there is no token to ask about");
  return {
    profile: GITHUB_PROFILE,
    read: {
      ...listing(deps),
      ...githubReviewReader(read),
      ...githubChecksReader(read),
      ...githubGateReader(read),
      readActor: actor,
    },
    write: writer(deps),
  };
}
