import { DIFF, FILES, HEAD_SHA } from "./fake-github.ts";
import type { Fault, Scenario } from "./gate-record.ts";

/** MOVED is a head pushed after the one reviewed, and TIP a base branch tip after the one reviewed. */
export const MOVED = "e".repeat(40);
const TIP = "f".repeat(40);
const SHA = "e".repeat(40);

const own = { sha: HEAD_SHA, ref: "wboard-7", repo: { full_name: "acme/app" } };
const main = { sha: "b".repeat(40), ref: "main", repo: { full_name: "acme/app", default_branch: "main" } };
const moved = { pull: { head: { ...own, sha: MOVED } } };

/** ANSWERS are the ways a request can fail. */
export const ANSWERS: Record<string, () => Response> = {
  "403 rate limit": () => new Response('{"message":"API rate limit exceeded"}', { status: 403 }),
  "403 no access": () => new Response('{"message":"Resource not accessible"}', { status: 403 }),
  "404": () => new Response("no", { status: 404 }),
  "429": () => new Response("no", { status: 429 }),
  "502": () => new Response("no", { status: 502 }),
  "not JSON": () => new Response("<html>"),
  "null body": () => Response.json(null),
  timeout: () => {
    throw new DOMException("The operation timed out.", "TimeoutError");
  },
  "network error": () => {
    throw new TypeError("fetch failed");
  },
};

/** TARGETS pick out one kind of request. */
export const TARGETS: Record<string, (url: URL, accept: string, method: string) => boolean> = {
  pull: (url, _, method) => method === "GET" && url.pathname.endsWith("/pulls/9"),
  issue: (url) => url.pathname.endsWith("/issues/7"),
  files: (url) => url.search === "?per_page=1" && url.pathname.includes("/compare/"),
  diff: (_, accept) => accept.endsWith(".diff"),
  checks: (url) => url.pathname.endsWith("/check-runs"),
  statuses: (url) => url.pathname.endsWith("/status"),
  rules: (url) => url.pathname.includes("/rules/"),
  branch: (url) => url.pathname.endsWith("/branches/main") && !url.pathname.includes("/rules/"),
  base: (url) => url.pathname.includes("/compare/") && url.search === "?per_page=1&page=1",
  tree: (url) => url.pathname.includes("/git/trees/"),
  merge: (_, __, method) => method === "PUT",
};

/** failing answers every request of one kind with one answer. */
export const failing = (target: string, answer: string): Fault => {
  return (url, accept, method) => (TARGETS[target]!(url, accept, method) ? ANSWERS[answer]!() : undefined);
};

const pull = (over: object) => ({
  state: "open",
  mergeable: true,
  mergeable_state: "clean",
  changed_files: 1,
  base: main,
  head: own,
  ...over,
});

/** nthPull answers the `nth` read of the pull request with `over` changed. */
export function nthPull(nth: number, over: object): () => Fault {
  return () => {
    let seen = 0;
    return (url, accept, method) =>
      TARGETS.pull!(url, accept, method) && ++seen === nth ? Response.json(pull(over)) : undefined;
  };
}

const run = (status: string, conclusion: string | null) => [{ status, conclusion, name: "ci", app: { id: 15368 } }];
const chmod = {
  files: [{ filename: "src/x.sh", status: "modified", sha: null, changes: 0 }],
  diff: "diff --git a/src/x.sh b/src/x.sh\nold mode 100644\nnew mode 100755\n",
};
const rename = {
  files: [{ filename: "src/y.ts", previous_filename: "src/x.ts", sha: SHA, status: "renamed", changes: 0 }],
  diff: "diff --git a/src/x.ts b/src/y.ts\nsimilarity index 100%\nrename from src/x.ts\nrename to src/y.ts\n",
  tree: [{ path: "src/y.ts", mode: "100644" }],
};
const newTip = { commit: { sha: TIP } };
const compare = (over: object) => ({ status: "ahead", total_commits: 1, files: [{ filename: "docs/a.md" }], ...over });

/** STATES are what GitHub may say about the pull request when wboard comes to act. */
export const STATES: Record<string, Scenario> = {
  "green and mergeable": {},
  "checks pending": { after: { runs: run("in_progress", null) } },
  "checks red": { after: { runs: run("completed", "failure") } },
  "checks missing": { after: { runs: [] } },
  "checks cancelled": { after: { runs: run("completed", "cancelled") } },
  "checks unreadable": { act: (url) => (TARGETS.checks!(url, "", "") ? Response.json({ total_count: 5 }) : undefined) },
  "no required checks": { after: { rules: [] } },
  "rules on a plan without them": { after: { rulesStatus: 403, rulesBody: "Upgrade to GitHub Pro" } },
  "mergeability unknown": { after: { pull: { mergeable: null } } },
  "cannot merge": { after: { pull: { mergeable: false, mergeable_state: "dirty" } } },
  "merge refused": { after: { mergeStatus: 409 } },
  "deploy red": { after: { deployRuns: run("completed", "failure") } },
  "moved head, same patch": { after: moved },
  "moved head, other patch": { after: { ...moved, diff: DIFF.replace("x = 1", "x = 3") } },
  "moved head, reviewed CI red": { after: { ...moved, commitRuns: { [HEAD_SHA]: run("completed", "failure") } } },
  "moved head, reviewed CI limited": { after: { ...moved, commitRuns: { [HEAD_SHA]: 429 } } },
  "moved head, reviewed CI gone": { after: { ...moved, commitRuns: { [HEAD_SHA]: 404 } } },
  "base moved, other file": { after: { branch: newTip, baseCompare: compare({}) } },
  "base moved, covered file": {
    after: { branch: newTip, baseCompare: compare({ files: [{ filename: "src/x.ts" }] }) },
  },
  "base moved, diverged": { after: { branch: newTip, baseCompare: compare({ status: "diverged" }) } },
  "base moved, list cut": { after: { branch: newTip, baseCompare: compare({ files: [] }) } },
  "branch without a commit": { after: { branch: { commit: null } } },
  "branch with an empty tip": { after: { branch: { commit: { sha: "" } } } },
  "empty tip at review start": { before: { branch: { commit: { sha: "" } } } },
  "cut file list": { after: { pull: { changed_files: 2 } } },
  "file without a blob ID": { after: { files: [{ filename: "src/x.ts", status: "modified", changes: 1 }] } },
  "file without a name": { after: { files: [{ sha: SHA }] } },
  "missing count": { after: { pull: { changed_files: undefined } } },
  "missing count at review start": { before: { pull: { changed_files: undefined } } },
  "over 300 files": { after: { pull: { changed_files: 301 } } },
  "chmod only": { before: chmod, after: chmod },
  "pure rename": { before: rename, after: rename },
  "version bump": { before: { files: [{ ...FILES[0], filename: "package.json" }] } },
  "odd diff header": { after: { diff: "diff --git x y\nindex 1..2 100644\n" } },
  fork: { after: { pull: { head: { ...own, repo: { full_name: "eve/app" } } } } },
  "wrong branch": { after: { pull: { head: { ...own, ref: "other" } } } },
  "not the default branch": { after: { pull: { base: { ...main, ref: "dev" } } } },
  "another repository": { after: { pull: { base: { ...main, repo: { full_name: "eve/app" } } } } },
  closed: { after: { pull: { state: "closed" } } },
  merged: { after: { pull: { state: "closed", merged: true } } },
  "closed at review start": { before: { pull: { state: "closed" } } },
  "fork at review start": { before: { pull: { head: { ...own, repo: { full_name: "eve/app" } } } } },
  "no commits": { after: { pull: { head: { ref: "wboard-7" } } } },
};

/** MIDWAY builds the scenarios where GitHub changes between two reads of one tick; each counts its own reads. */
export const MIDWAY: Record<string, () => Scenario> = {
  "head moves during the facts read": () => ({ act: nthPull(2, moved.pull)() }),
  "head moves during the review start": () => ({ start: nthPull(2, moved.pull)() }),
  "null body for the verdict's base tip": () => {
    let seen = 0;
    // Each tick reads the branch three times: for the checks, for the required checks, then for the tip.
    return { act: (url) => (TARGETS.branch!(url, "", "") && ++seen % 3 === 0 ? Response.json(null) : undefined) };
  },
  "closes during the facts read": () => ({ act: nthPull(2, { state: "closed" })() }),
};
