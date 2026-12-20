import { sessionUrls } from "@/core/sessions.ts";
import { taskId, type Checks, type Pull, type PullState, type Review, type Task } from "@/core/task.ts";

type Node = Record<string, unknown>;

const node = (value: unknown): Node | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Node) : undefined;

const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

/** nodes reads a GraphQL connection's `nodes` list, skipping nulls. */
export function nodes(connection: unknown): Node[] {
  const list = node(connection)?.nodes;
  return Array.isArray(list) ? list.map(node).filter((item) => item !== undefined) : [];
}

const PULL_STATES: Record<string, PullState> = { OPEN: "open", CLOSED: "closed", MERGED: "merged" };
const CHECKS: Record<string, Checks> = {
  SUCCESS: "success",
  FAILURE: "failure",
  ERROR: "failure",
  PENDING: "pending",
  EXPECTED: "pending",
};
const REVIEWS: Record<string, Review> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes",
  REVIEW_REQUIRED: "required",
};

function pull(value: Node): Pull | undefined {
  const number = value.number;
  const url = str(value.url);
  const state = PULL_STATES[str(value.state) ?? ""];
  if (typeof number !== "number" || !url || !state) return undefined;
  const rollup = node(node(nodes(value.commits)[0]?.commit)?.statusCheckRollup);
  return {
    number,
    url,
    state,
    draft: value.isDraft === true,
    ...(str(value.headRefOid) && { head: str(value.headRefOid) }),
    checks: CHECKS[str(rollup?.state) ?? ""],
    review: REVIEWS[str(value.reviewDecision) ?? ""],
    reviewers: nodes(value.reviewRequests).flatMap((request) => {
      const reviewer = node(request.requestedReviewer);
      return (str(reviewer?.login) ?? str(reviewer?.combinedSlug))?.toLowerCase() ?? [];
    }),
  };
}

/** pickPull chooses the pull request that speaks for an issue: an open one first, else the newest. */
export function pickPull(pulls: Pull[]): Pull | undefined {
  return pulls.find((item) => item.state === "open") ?? pulls.toSorted((a, b) => b.number - a.number)[0];
}

const PRIORITY_LABEL = /^p[0-9]$/i;

/** parseTask turns one search or project node into a task, or undefined when it is not an issue or pull request. */
export function parseTask(value: unknown, extra: { status?: string; priority?: string } = {}): Task | undefined {
  const item = node(value);
  const kind = item?.__typename === "Issue" ? "issue" : item?.__typename === "PullRequest" ? "pr" : undefined;
  const repo = str(node(item?.repository)?.nameWithOwner);
  const number = item?.number;
  if (!item || !kind || !repo || typeof number !== "number") return undefined;
  const labels = nodes(item.labels).flatMap((label) => str(label.name) ?? []);
  const ids = nodes(item.assignees)
    .filter((user) => str(user.login))
    .map((user) => (typeof user.databaseId === "number" ? String(user.databaseId) : undefined));
  const repoDb = node(item.repository)?.databaseId;
  const repoId = typeof repoDb === "number" ? String(repoDb) : undefined;
  const own = kind === "pr" ? pull(item) : undefined;
  const pullNodes = kind === "issue" ? nodes(item.closedByPullRequestsReferences) : [item];
  const linked = kind === "issue" ? pickPull(pullNodes.flatMap((p) => pull(p) ?? [])) : own;
  const messages = pullNodes.flatMap((p) => nodes(p.history).flatMap((c) => str(node(c.commit)?.message) ?? []));
  const sessions = sessionUrls(messages);
  return {
    id: taskId(repo, number),
    kind,
    repo,
    number,
    title: str(item.title) ?? "",
    url: str(item.url) ?? "",
    state: kind === "pr" ? (own?.state ?? "open") : str(item.issueState) === "OPEN" ? "open" : "closed",
    assignees: nodes(item.assignees).flatMap((user) => str(user.login) ?? []),
    ...(ids.some((id) => id !== undefined) && { assigneeIds: ids }),
    ...(repoId && { repoId }),
    labels,
    priority: extra.priority ?? labels.find((label) => PRIORITY_LABEL.test(label))?.toUpperCase(),
    status: extra.status,
    updatedAt: str(item.updatedAt) ?? "",
    pull: linked,
    sessions: sessions.length > 0 ? sessions : undefined,
  };
}
