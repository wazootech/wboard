import type { Fetch } from "@/github/client.ts";

/** GitHubCall is one request the fake GitHub got. */
export interface GitHubCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  /** timed says the request carried an abort signal. */
  timed: boolean;
}

/** FakeGitHubOptions shapes what the fake GitHub answers for acme/app: issue #7, pull request #9 and its diff. */
export interface FakeGitHubOptions {
  diff?: string;
  body?: string;
  /** status answers every request with this HTTP status instead. */
  status?: number;
  /** pull is merged into the pull request's JSON. */
  pull?: Record<string, unknown>;
}

/** DIFF is the diff the fake GitHub answers by default. */
export const DIFF = "diff --git a/src/x.ts b/src/x.ts\n+export const x = 1;\n";

/** HEAD_SHA is the head commit of the fake pull request. */
export const HEAD_SHA = "h".repeat(40);

/** fakeGitHub answers the issue, the pull request and the diff between its commits, and records every request. */
export function fakeGitHub(options: FakeGitHubOptions = {}) {
  const calls: GitHubCall[] = [];
  const pull = {
    state: "open",
    base: { sha: "b".repeat(40), ref: "main", repo: { full_name: "acme/app", default_branch: "main" } },
    head: { sha: HEAD_SHA, ref: "wboard-7", repo: { full_name: "acme/app" } },
    ...options.pull,
  };
  const fetcher: Fetch = async (url, init) => {
    const headers = init.headers as Record<string, string>;
    calls.push({ url, method: init.method ?? "GET", headers, timed: init.signal instanceof AbortSignal });
    if (options.status) return new Response("no", { status: options.status });
    if (url.endsWith("/issues/7")) return Response.json({ title: "Make x", body: options.body ?? "x should be 1" });
    if (url.endsWith("/pulls/9")) return Response.json(pull);
    if (url.includes(`/compare/${"b".repeat(40)}...${HEAD_SHA}`)) return new Response(options.diff ?? DIFF);
    return new Response("not found", { status: 404 });
  };
  return { calls, fetcher };
}
