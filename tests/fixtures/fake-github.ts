import type { Fetch } from "@/core/fetch.ts";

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
  /** commitFiles is the file list of a comparison ending at a commit, when it differs from `files`. */
  commitFiles?: Record<string, Record<string, unknown>[]>;
  /** runs are the check runs on the head, and deployRuns those on the merge commit; one passed run by default. */
  runs?: CheckRun[];
  deployRuns?: CheckRun[];
  /** commitRuns are one commit's check runs, or the HTTP status its check runs answer. */
  commitRuns?: Record<string, CheckRun[] | number>;
  /** checksStatus answers the check runs with this HTTP status instead. */
  checksStatus?: number;
  /** statuses are the commit statuses on every commit; none by default. */
  statuses?: { context: string; state: string }[];
  /** suites are the check suites on the head, and deploySuites those on the merge commit; none by default. */
  suites?: CheckSuite[];
  deploySuites?: CheckSuite[];
  /**
   * rules are main's branch rules, 100 a page; by default one rule requires `ci`. rulesStatus answers them with this
   * HTTP status, and rulesBody, instead.
   */
  rules?: unknown[];
  rulesStatus?: number;
  rulesBody?: string;
  /** branch is merged into main's branch answer, which is unprotected by default. */
  branch?: Record<string, unknown>;
  /** tree is the head commit's recursive tree, empty by default; treeStatus answers it with this HTTP status instead. */
  tree?: { path: string; mode: string }[];
  treeStatus?: number;
  /** mergeStatus answers a merge with this HTTP status instead of merging. */
  mergeStatus?: number;
  /** baseCompare answers the comparison of the base branch with its earlier tip. */
  baseCompare?: Record<string, unknown>;
  /** during runs as a request for that part is answered, such as a push that lands meanwhile. */
  during?: { files?: () => void; merge?: () => void };
}

/** FILES is the fake pull request's one changed file. */
export const FILES: Record<string, unknown>[] = [{ filename: "src/x.ts", status: "modified", sha: "e".repeat(40) }];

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
  name?: string;
  app?: { id: number };
}

/** REQUIRE_CI is a ruleset rule that requires the check `ci`. */
export const REQUIRE_CI = [
  { type: "required_status_checks", parameters: { required_status_checks: [{ context: "ci" }] } },
];

/** CheckSuite is one check suite the fake GitHub reports on a commit. */
export interface CheckSuite {
  status: string;
  conclusion?: string | null;
  app: { id: number };
  latest_check_runs_count: number;
}

/** GREEN is one passed check run, `ci` from GitHub Actions. */
export const GREEN: CheckRun[] = [{ status: "completed", conclusion: "success", name: "ci", app: { id: 15368 } }];

/** isFileList says whether a request is for the files changed between two commits, not for their diff. */
export const isFileList = (url: string) => url.includes(`...${HEAD_SHA}?per_page=1`);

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
    if (path.endsWith("/pulls/9/files")) {
      const start = (Number(page ?? 1) - 1) * 100;
      const listed = (options.files ?? FILES).slice(start, start + 100);
      options.during?.files?.();
      return Response.json(listed);
    }
    if (path.endsWith("/pulls/9/merge")) {
      options.during?.merge?.();
      // As GitHub does: a merge pinned to a commit that is no longer the head is refused.
      const moved = body !== undefined && JSON.parse(body).sha !== (pull().head as { sha: string }).sha;
      const status = options.mergeStatus ?? (moved ? 409 : 200);
      return status === 200 ? Response.json({ merged: true, sha: MERGE_SHA }) : new Response("no", { status });
    }
    if (path.endsWith("/check-runs")) {
      if (options.checksStatus) return new Response("no", { status: options.checksStatus });
      const own = Object.entries(options.commitRuns ?? {}).find(([sha]) => path.includes(sha))?.[1];
      if (typeof own === "number") return new Response("no", { status: own });
      const runs = own ?? (path.includes(MERGE_SHA) ? options.deployRuns : options.runs) ?? GREEN;
      return Response.json({ total_count: runs.length, check_runs: runs });
    }
    if (path.endsWith("/status")) {
      const statuses = options.statuses ?? [];
      return Response.json({ state: "pending", total_count: statuses.length, statuses });
    }
    if (path.endsWith("/check-suites")) {
      const suites = (path.includes(MERGE_SHA) ? options.deploySuites : options.suites) ?? [];
      return Response.json({ total_count: suites.length, check_suites: suites });
    }
    if (path.endsWith("/rules/branches/main")) {
      if (options.rulesStatus) return new Response(options.rulesBody ?? "no", { status: options.rulesStatus });
      const start = (Number(page ?? 1) - 1) * 100;
      return Response.json((options.rules ?? REQUIRE_CI).slice(start, start + 100));
    }
    if (path.endsWith("/branches/main"))
      return Response.json({ name: "main", protected: false, commit: { sha: "a".repeat(40) }, ...options.branch });
    if (path.includes("/git/trees/")) {
      if (options.treeStatus) return new Response("no", { status: options.treeStatus });
      return Response.json({ tree: options.tree ?? [], truncated: false });
    }
    const head = (pull().head as { sha?: string }).sha;
    const range = /\/compare\/[0-9a-z]+\.\.\.([0-9a-z]+)$/.exec(path)?.[1];
    const listing = range !== undefined && (range === head || options.commitFiles?.[range] !== undefined);
    if (listing && new URL(url).searchParams.has("per_page")) {
      options.during?.files?.();
      return Response.json({ files: options.commitFiles?.[range] ?? options.files ?? FILES });
    }
    if (path.includes("/compare/") && new URL(url).searchParams.has("per_page"))
      return Response.json(options.baseCompare ?? { status: "ahead", total_commits: 0, files: [] });
    if (path.includes("/compare/")) return new Response(options.diff ?? DIFF);
    return new Response("not found", { status: 404 });
  };
  return { calls, fetcher, options };
}
