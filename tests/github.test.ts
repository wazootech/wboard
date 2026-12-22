import { describe, expect, test } from "bun:test";
import { parseConfig } from "@/config/parse.ts";
import type { Fetch } from "@/core/fetch.ts";
import { createGitHub, GitHubError } from "@/github/client.ts";
import { parseTask } from "@/github/parse.ts";
import { projectBands } from "@/github/project.ts";
import { refreshLists } from "@/github/refresh.ts";
import { collectTasks, statusQuery } from "@/github/sources.ts";

const issue = (number: number, extra: Record<string, unknown> = {}) => ({
  __typename: "Issue",
  number,
  title: `Issue ${number}`,
  url: `https://github.com/acme/app/issues/${number}`,
  updatedAt: "2026-12-01T00:00:00Z",
  issueState: "OPEN",
  repository: { nameWithOwner: "Acme/App" },
  assignees: { nodes: [{ login: "ada" }] },
  labels: { nodes: [{ name: "p1" }, { name: "bug" }] },
  closedByPullRequestsReferences: { nodes: [] },
  ...extra,
});

const prNode = (number: number, state: string, check = "SUCCESS") => ({
  number,
  url: `https://github.com/acme/app/pull/${number}`,
  state,
  isDraft: false,
  reviewDecision: "REVIEW_REQUIRED",
  commits: { nodes: [{ commit: { statusCheckRollup: { state: check } } }] },
});

describe("parseTask", () => {
  test("reads an issue and prefers its open pull request", () => {
    const task = parseTask(
      issue(7, { closedByPullRequestsReferences: { nodes: [prNode(9, "CLOSED"), prNode(8, "OPEN", "PENDING")] } }),
    );
    expect(task).toMatchObject({ id: "acme/app#7", kind: "issue", priority: "P1", assignees: ["ada"] });
    expect(task?.pull).toMatchObject({ number: 8, state: "open", checks: "pending", review: "required" });
  });
  test("reads a pull request as its own pull", () => {
    const node = { ...issue(3), __typename: "PullRequest", ...prNode(3, "MERGED") };
    expect(parseTask(node)).toMatchObject({ kind: "pr", state: "merged", pull: { number: 3 } });
  });
  test("skips what is not an issue or pull request", () => {
    expect(parseTask({ __typename: "DraftIssue" })).toBeUndefined();
    expect(parseTask(null)).toBeUndefined();
  });
});

const respond = (bodies: unknown[]): Fetch => {
  let call = 0;
  return async () => Response.json(bodies[call++]);
};

describe("collectTasks", () => {
  test("merges sources, keeps project fields, and filters by Status", async () => {
    const config = parseConfig({ org: "acme", sources: [{ search: "is:open" }, { project: 1, status: ["Todo"] }] });
    const github = createGitHub(
      "t",
      respond([
        { data: { search: { pageInfo: { hasNextPage: false }, nodes: [issue(1), issue(2)] } } },
        {
          data: {
            organization: {
              projectV2: {
                items: {
                  pageInfo: { hasNextPage: false },
                  nodes: [
                    { status: { name: "Todo" }, priority: { name: "P0" }, content: issue(1) },
                    { status: { name: "Done" }, priority: null, content: issue(5) },
                  ],
                },
              },
            },
          },
        },
      ]),
    );
    const tasks = await collectTasks(github, config);
    expect(tasks.map((task) => task.id)).toEqual(["acme/app#1", "acme/app#2"]);
    expect(tasks[0]).toMatchObject({ status: "Todo", priority: "P1" });
  });
  test("skips project items the token may not see, as a GitHub App token gets them", async () => {
    const config = parseConfig({ org: "acme", sources: [{ project: 1 }] });
    const forbidden = { type: "FORBIDDEN", message: "Resource not accessible by integration" };
    const items = { pageInfo: { hasNextPage: false }, nodes: [{ content: issue(1) }, { content: null }] };
    const github = createGitHub(
      "t",
      respond([{ data: { organization: { projectV2: { items } } }, errors: [forbidden] }]),
    );
    expect((await collectTasks(github, config)).map((task) => task.id)).toEqual(["acme/app#1"]);
    const failing = createGitHub("t", respond([{ data: null, errors: [forbidden] }]));
    expect(await failing.graphql("q", {}).catch((error: unknown) => error)).toBeInstanceOf(GitHubError);
  });
  test("asks GitHub to filter by Status, so limit counts matching items past the first pages", async () => {
    const config = parseConfig({ org: "acme", sources: [{ project: 1, status: ["Todo", "In Progress"], limit: 150 }] });
    const sent: Record<string, unknown>[] = [];
    const page = (from: number, count: number, more: boolean) => ({
      data: {
        organization: {
          projectV2: {
            items: {
              pageInfo: { hasNextPage: more, endCursor: `c${from + count}` },
              nodes: Array.from({ length: count }, (_, i) => ({ status: { name: "Todo" }, content: issue(from + i) })),
            },
          },
        },
      },
    });
    const bodies = [page(1, 100, true), page(101, 50, true)];
    const github = createGitHub("t", async (_url, init) => {
      sent.push(JSON.parse(String(init.body)).variables);
      return Response.json(bodies[sent.length - 1]);
    });
    const tasks = await collectTasks(github, config);
    expect(tasks).toHaveLength(150);
    expect(tasks.at(-1)?.id).toBe("acme/app#150");
    expect(sent.map((vars) => [vars.first, vars.after, vars.query])).toEqual([
      [100, undefined, '"Status":"Todo","In Progress"'],
      [50, "c101", '"Status":"Todo","In Progress"'],
    ]);
  });
  test("statusQuery quotes names and leaves an empty list unfiltered", () => {
    expect(statusQuery("Stage", ['Say "hi"'])).toBe('"Stage":"Say hi"');
    expect(statusQuery("Status", [])).toBeUndefined();
  });
  test("first: reads those Priority values, then the rest, and reports each band", async () => {
    const config = parseConfig({ org: "acme", sources: [{ project: 1, status: ["Todo"], first: ["P0"], limit: 3 }] });
    const sent: unknown[] = [];
    const items = (numbers: number[]) => ({
      data: {
        organization: {
          projectV2: {
            items: {
              pageInfo: { hasNextPage: false },
              nodes: numbers.map((n) => ({ status: { name: "Todo" }, content: issue(n) })),
            },
          },
        },
      },
    });
    const bodies = [items([1]), items([2, 3])];
    const github = createGitHub("t", async (_url, init) => {
      const variables = JSON.parse(String(init.body)).variables;
      sent.push([variables.query, variables.first]);
      return Response.json(bodies[sent.length - 1]);
    });
    const seen: string[][] = [];
    const tasks = await collectTasks(github, config, (so) => seen.push(so.map((task) => task.id)));
    expect(sent).toEqual([
      ['"Status":"Todo" "Priority":"P0"', 3],
      ['"Status":"Todo" -"Priority":"P0"', 2],
    ]);
    expect(seen).toEqual([["acme/app#1"], ["acme/app#1", "acme/app#2", "acme/app#3"]]);
    expect(tasks).toHaveLength(3);
  });
  test("projectBands is one band without first:, and leaves out an empty Status list", () => {
    const config = parseConfig({ org: "acme", sources: [{ project: 1 }, { project: 1, first: ["P0", "P1"] }] });
    const [plain, banded] = config.sources as Parameters<typeof projectBands>[1][];
    expect(projectBands(config, plain!)).toEqual([undefined]);
    expect(projectBands(config, banded!)).toEqual(['"Priority":"P0","P1"', '-"Priority":"P0","P1"']);
  });
  test("refreshLists reads changed project items since the day before, and searches again", async () => {
    const config = parseConfig({ org: "acme", sources: [{ project: 1, status: ["Todo"] }, { search: "is:open" }] });
    const sent: unknown[] = [];
    const changed = [
      { status: { name: "Done" }, content: issue(1) },
      { status: { name: "Todo" }, content: issue(4, { title: "Renamed" }) },
    ];
    const bodies = [
      { data: { organization: { projectV2: { items: { pageInfo: { hasNextPage: false }, nodes: changed } } } } },
      { data: { search: { pageInfo: { hasNextPage: false }, nodes: [issue(7)] } } },
    ];
    const github = createGitHub("t", async (_url, init) => {
      const variables = JSON.parse(String(init.body)).variables;
      sent.push(variables.query ?? variables.q);
      return Response.json(variables.q ? bodies[1] : bodies[0]);
    });
    const before = [[1, 2, 3].flatMap((n) => parseTask(issue(n), { status: "Todo" }) ?? []), []];
    const since = Date.parse("2026-12-13T05:00:00Z");
    const lists = await refreshLists(github, config, before, since);
    expect(sent.sort()).toEqual(["is:open", "updated:>=2026-12-12"]);
    expect(lists[0]?.map((t) => [t.number, t.title])).toEqual([
      [2, "Issue 2"],
      [3, "Issue 3"],
      [4, "Renamed"],
    ]);
    expect(lists[1]?.map((t) => t.number)).toEqual([7]);
  });
  test("reports GraphQL errors without the token", async () => {
    const github = createGitHub("secret-token", respond([{ errors: [{ message: "Bad query" }] }]));
    const failure = github.graphql("q", {}).catch((error: unknown) => error);
    expect(await failure).toBeInstanceOf(GitHubError);
    expect(String(await failure)).not.toContain("secret-token");
  });
});
