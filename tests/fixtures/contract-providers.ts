import type { RepoDirectory } from "@/core/scm/directory.ts";
import { presentOf } from "@/core/scm/fact.ts";
import type { SourceProvider } from "@/core/scm/provider.ts";
import type { CheckResult } from "@/core/scm/view.ts";
import { githubProvider } from "@/github/provider.ts";
import { githubWriteSide } from "@/github/review-settings.ts";
import { newForge, tipOf } from "./fake-forge.ts";
import { forgeDirectory, forgeProvider } from "./fake-provider.ts";
import { fakeGitHub, HEAD_SHA, MERGE_SHA } from "./fake-github.ts";

/** NOWHERE is a revision ID neither provider has. */
export const NOWHERE = "0".repeat(40);

/** Subject is one provider under the contract's cases, with the changes a case makes to it. */
export interface Subject {
  provider: SourceProvider;
  directory: RepoDirectory;
  head(): string;
  checks(result: CheckResult): void;
  unmergeable(): void;
  /** refuse adds a branch rule that refuses the merge. */
  refuse(): void;
  lose(what: "answer" | "merge" | "readback"): void;
}

/** forgeSubject is the fake provider. */
export function forgeSubject(): Subject {
  const forge = newForge();
  return {
    provider: forgeProvider(forge),
    directory: forgeDirectory(forge),
    head: () => tipOf(forge, "wboard-7"),
    checks: (result) => void (forge.checks[tipOf(forge, "wboard-7")] = presentOf(result)),
    unmergeable: () => void (forge.mergeable = false),
    refuse: () => void (forge.refuses = true),
    lose: (what) => void (forge.lose = what),
  };
}

const RUNS = {
  passed: { status: "completed", conclusion: "success" },
  failed: { status: "completed", conclusion: "failure" },
  pending: { status: "in_progress", conclusion: null },
};

/** githubSubject is GitHub's adapter over fake HTTP answers, made to remember a merge and to lack NOWHERE. */
export function githubSubject(): Subject {
  const gh = fakeGitHub();
  let lost: "answer" | "merge" | "readback" | undefined;
  let merged = false;
  let dropped = false;
  const held: string[] = [];
  const fetch: typeof gh.fetcher = async (url, init) => {
    if (url.includes(NOWHERE)) return new Response("not found", { status: 404 });
    if (url.includes("/assignees") || url.endsWith("/issues/7")) {
      if (init.method === "POST") held.push(...(JSON.parse(String(init.body)).assignees as string[]));
      return Response.json({ title: "Make x", body: "x", assignees: held.map((login) => ({ login })) });
    }
    const merging = init.method === "PUT";
    if (merging && merged) return new Response("no", { status: 405 });
    if (merging && lost === "merge") throw new TypeError("fetch failed");
    if (dropped && lost === "readback") throw new TypeError("fetch failed");
    const response = await gh.fetcher(url, init);
    if (merging && response.ok) {
      merged = true;
      gh.options.pull = { ...gh.options.pull, state: "closed", merged: true, merge_commit_sha: MERGE_SHA };
      if (lost) {
        dropped = true;
        throw new TypeError("fetch failed");
      }
    }
    return response;
  };
  const { directory } = githubWriteSide({ org: "acme", fetch });
  const provider = githubProvider({
    fetch,
    directory,
    token: "read-token",
    assignToken: "assign-token",
    merge: { org: "acme", token: "merge-token" },
  });
  return {
    provider,
    directory,
    head: () => HEAD_SHA,
    checks: (result) => void (gh.options.runs = [{ ...RUNS[result], name: "ci", app: { id: 15368 } }]),
    unmergeable: () => {
      gh.options.pull = { mergeable: false, mergeable_state: "dirty" };
      gh.options.mergeStatus = 405;
    },
    refuse: () => void (gh.options.mergeStatus = 405),
    lose: (what) => void (lost = what),
  };
}
