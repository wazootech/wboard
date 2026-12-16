import type { Fetch } from "@/github/client.ts";

/** GitHubCall is one request the fake GitHub got. */
export interface GitHubCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  /** timed says the request carried an abort signal. */
  timed: boolean;
  body?: string;
}

/** FakeGitHubOptions shapes what the fake GitHub answers for acme/app: issue #7, pull request #9 and its diff. */
export interface FakeGitHubOptions {
  diff?: string;
  body?: string;
  /** status answers every request with this HTTP status instead. */
  status?: number;
  /** pull is merged into the pull request's JSON. */
  pull?: Record<string, unknown>;
  /** files is the pull request's file list; one plain file by default. */
  files?: Record<string, unknown>[];
  /** runs are the check runs on the head, and deployRuns those on the merge commit; one passed run by default. */
  runs?: CheckRun[];
  deployRuns?: CheckRun[];
  /** checksStatus answers the check runs with this HTTP status instead. */
  checksStatus?: number;
  /** mergeStatus answers a merge with this HTTP status instead of merging. */
  mergeStatus?: number;
}

/** FILES is the fake pull request's one changed file. */
export const FILES: Record<string, unknown>[] = [{ filename: "src/x.ts", status: "modified" }];

/** DIFF is the diff the fake GitHub answers by default. */
export const DIFF =
  "diff --git a/src/x.ts b/src/x.ts\nindex 1111111..2222222 100644\n--- a/src/x.ts\n+++ b/src/x.ts\n@@ -0,0 +1 @@\n+export const x = 1;\n";

/** HEAD_SHA is the head commit of the fake pull request. */
export const HEAD_SHA = "c".repeat(40);

/** MERGE_SHA is the merge commit the fake GitHub answers a merge with. */
export const MERGE_SHA = "d".repeat(40);

/** CheckRun is one check run the fake GitHub reports on a commit. */
export interface CheckRun {
  status: string;
  conclusion: string | null;
}

/** GREEN is one passed check run. */
export const GREEN: CheckRun[] = [{ status: "completed", conclusion: "success" }];

/**
 * fakeGitHub answers the issue, the pull request, its files and checks, the diff between its commits, and merges, and
 * records every request. It reads `options` on each request, so a test can change them between syncs.
 */
export function fakeGitHub(options: FakeGitHubOptions = {}) {
  const calls: GitHubCall[] = [];
  const pull = () => ({
    state: "open",
    mergeable: true,
    mergeable_state: "clean",
    changed_files: (options.files ?? FILES).length,
    base: { sha: "b".repeat(40), ref: "main", repo: { full_name: "acme/app", default_branch: "main" } },
    head: { sha: HEAD_SHA, ref: "wboard-7", repo: { full_name: "acme/app" } },
    ...options.pull,
  });
  const fetcher: Fetch = async (url, init) => {
    const headers = init.headers as Record<string, string>;
    const body = typeof init.body === "string" ? init.body : undefined;
    calls.push({ url, method: init.method ?? "GET", headers, timed: init.signal instanceof AbortSignal, body });
    if (options.status) return new Response("no", { status: options.status });
    const path = new URL(url).pathname;
    const page = new URL(url).searchParams.get("page");
    if (path.endsWith("/issues/7")) return Response.json({ title: "Make x", body: options.body ?? "x should be 1" });
    if (path.endsWith("/pulls/9")) return Response.json(pull());
    if (path.endsWith("/pulls/9/files")) return Response.json(page === "1" ? (options.files ?? FILES) : []);
    if (path.endsWith("/pulls/9/merge")) {
      const status = options.mergeStatus ?? 200;
      return status === 200 ? Response.json({ merged: true, sha: MERGE_SHA }) : new Response("no", { status });
    }
    if (path.endsWith("/check-runs")) {
      if (options.checksStatus) return new Response("no", { status: options.checksStatus });
      const runs = (path.includes(MERGE_SHA) ? options.deployRuns : options.runs) ?? GREEN;
      return Response.json({ total_count: runs.length, check_runs: runs });
    }
    if (path.endsWith("/status")) return Response.json({ state: "pending", total_count: 0 });
    if (path.includes("/compare/")) return new Response(options.diff ?? DIFF);
    return new Response("not found", { status: 404 });
  };
  return { calls, fetcher, options };
}
