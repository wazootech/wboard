import { describe, expect, test } from "bun:test";
import { parseConfig } from "@/config/parse.ts";
import { CapabilityError } from "@/core/scm/capability.ts";
import { GITHUB } from "@/core/scm/github.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import type { Fetch } from "@/core/fetch.ts";
import { createGitHub } from "@/github/client.ts";
import { githubListWorkItems, githubPollEvents } from "@/github/list.ts";

const REPO: RepoRef = { repo: "repo_00000000-0000-4000-8000-000000000001", binding: { provider: GITHUB, id: "42" } };
const directory: RepoDirectory = {
  resolve: async (locator) => (locator.toLowerCase() === "acme/app" ? REPO : undefined),
  locatorOf: () => "acme/app",
};

const issue = (number: number, updatedAt: string, extra: Record<string, unknown> = {}) => ({
  __typename: "Issue",
  number,
  title: `Issue ${number}`,
  url: `https://github.com/acme/app/issues/${number}`,
  updatedAt,
  issueState: "OPEN",
  repository: { nameWithOwner: "Acme/App", databaseId: 42 },
  assignees: { nodes: [{ login: "Ada", databaseId: 7 }, { login: "nobody" }] },
  labels: { nodes: [] },
  closedByPullRequestsReferences: { nodes: [] },
  ...extra,
});

const pull = {
  number: 9,
  url: "https://github.com/acme/app/pull/9",
  state: "OPEN",
  isDraft: false,
  headRefOid: "abc",
  reviewDecision: "APPROVED",
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
};

const reply =
  (nodes: unknown[]): Fetch =>
  async () =>
    Response.json({ data: { organization: { projectV2: { items: { pageInfo: { hasNextPage: false }, nodes } } } } });

const config = parseConfig({ org: "acme", sources: [{ project: 1, status: ["Todo"] }] });
const NOW = "2026-12-10T00:00:00Z";

describe("githubListWorkItems", () => {
  test("lists a project source as work item views", async () => {
    const nodes = [
      {
        status: { name: "Todo" },
        priority: { name: "P0" },
        content: issue(1, NOW, { closedByPullRequestsReferences: { nodes: [pull] } }),
      },
      { status: { name: "Todo" }, content: { ...issue(2, NOW), repository: { nameWithOwner: "other/repo" } } },
    ];
    const list = githubListWorkItems({ github: createGitHub("t", reply(nodes)), config, directory });
    const page = await list({ scope: "0", limit: 10, changedSince: null }, null);
    expect(page.next).toBeNull();
    expect(page.items).toHaveLength(1);
    const [item] = page.items;
    expect(item?.ref).toMatchObject({ locator: "acme/app#1", ref: { kind: "issue", id: "1", repo: REPO } });
    expect(item?.assignees).toEqual([{ account: "7", handle: "ada" }]);
    expect(item?.fields).toEqual({ Status: "Todo", Priority: "P0" });
    expect(item?.change?.evaluation.checks).toEqual({ state: "present", value: "passed" });
    expect(item?.change?.evaluation.review).toEqual({ state: "present", value: "approved" });
    expect(item?.change?.evaluation.mergeable.state).toBe("unknown");
  });
  test("a changed-since read marks items that left the source out of scope", async () => {
    const nodes = [
      { status: { name: "Done" }, content: issue(1, NOW) },
      { status: { name: "Todo" }, content: issue(2, NOW) },
    ];
    const list = githubListWorkItems({ github: createGitHub("t", reply(nodes)), config, directory });
    const page = await list({ scope: "0", limit: 10, changedSince: Date.parse(NOW) - 1000 }, null);
    expect(page.items.map((item) => [item.ref.ref.id, item.inScope])).toEqual([
      ["2", true],
      ["1", false],
    ]);
  });
  test("an unknown scope or a bad cursor refuses", async () => {
    const list = githubListWorkItems({ github: createGitHub("t", reply([])), config, directory });
    await expect(list({ scope: "0", limit: 1, changedSince: null }, "x")).rejects.toThrow("not a number");
    await expect(list({ scope: "", limit: 1, changedSince: null }, null)).rejects.toThrow("not a number");
    await expect(list({ scope: "3", limit: 1, changedSince: null }, null)).rejects.toThrow("no source");
  });
  test("a cut result returns a cursor that serves the rest", async () => {
    const nodes = [1, 2, 3].map((n) => ({ status: { name: "Todo" }, content: issue(n, NOW) }));
    const list = githubListWorkItems({ github: createGitHub("t", reply(nodes)), config, directory });
    const first = await list({ scope: "0", limit: 2, changedSince: null }, null);
    expect(first.items.map((i) => i.ref.ref.id)).toEqual(["1", "2"]);
    expect(first.next).toBe("2");
    const rest = await list({ scope: "0", limit: 2, changedSince: null }, first.next);
    expect(rest.items.map((i) => i.ref.ref.id)).toEqual(["3"]);
    expect(rest.next).toBeNull();
  });
  test("a changed-since read filters on the project item's time", async () => {
    const nodes = [
      { updatedAt: "2026-12-11T00:00:00Z", status: { name: "Done" }, content: issue(1, "2026-12-01T00:00:00Z") },
      { updatedAt: "2026-12-01T00:00:00Z", status: { name: "Todo" }, content: issue(2, "2026-12-01T00:00:00Z") },
    ];
    const list = githubListWorkItems({ github: createGitHub("t", reply(nodes)), config, directory });
    const page = await list({ scope: "0", limit: 10, changedSince: Date.parse(NOW) }, null);
    expect(page.items.map((i) => [i.ref.ref.id, i.inScope])).toEqual([["1", false]]);
  });
});

describe("githubPollEvents", () => {
  const nodes = [
    { status: { name: "Todo" }, content: issue(1, "2026-12-10T00:00:00Z") },
    { status: { name: "Done" }, content: issue(2, "2026-12-11T00:00:00Z") },
    { status: { name: "Todo" }, content: issue(3, "2026-12-01T00:00:00Z") },
  ];
  const poll = () => githubPollEvents({ github: createGitHub("t", reply(nodes)), config, directory });
  test("reports changes and removals since the cursor, oldest first", async () => {
    const page = await poll()(String(Date.parse("2026-12-05T00:00:00Z")), 10);
    expect(page.items.map((e) => [e.subject.id, e.removed])).toEqual([
      ["1", false],
      ["2", true],
    ]);
    expect(Number(page.next)).toBeGreaterThan(Date.parse("2026-12-11T00:00:00Z"));
  });
  test("a full page resumes just past its last event", async () => {
    const page = await poll()("0", 1);
    expect(page.items).toHaveLength(1);
    expect(page.next).toBe(String((page.items[0]?.at ?? 0) + 1));
  });
  test("polls to the end through tied times, seeing each event once", async () => {
    const tied = [1, 2, 3, 4].map((n) => ({ status: { name: "Todo" }, content: issue(n, NOW) }));
    const run = githubPollEvents({ github: createGitHub("t", reply(tied)), config, directory });
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const page: { items: { subject: { id: string } }[]; next: string | null } = await run(cursor, 2);
      seen.push(...page.items.map((e) => e.subject.id));
      if (page.items.length === 0) break;
      cursor = page.next;
    }
    expect(seen.sort()).toEqual(["1", "2", "3", "4"]);
  });
  test("reads past the source limit, and uses the project item's time", async () => {
    const small = parseConfig({ org: "acme", sources: [{ project: 1, status: ["Todo"], limit: 1 }] });
    const many = [
      { status: { name: "Todo" }, content: issue(3, "2026-12-10T00:00:00Z") },
      { status: { name: "Todo" }, content: issue(2, "2026-12-11T00:00:00Z") },
      { updatedAt: "2026-12-12T00:00:00Z", status: { name: "Done" }, content: issue(1, "2026-12-01T00:00:00Z") },
    ];
    // Serves one node per page, as GitHub does when `first` is small.
    const paged: Fetch = async (_url, init) => {
      const vars = JSON.parse(String(init?.body)).variables as { after?: string };
      const at = vars.after ? Number(vars.after) : 0;
      const items = { pageInfo: { hasNextPage: at + 1 < many.length, endCursor: String(at + 1) }, nodes: [many[at]] };
      return Response.json({ data: { organization: { projectV2: { items } } } });
    };
    const run = githubPollEvents({ github: createGitHub("t", paged), config: small, directory });
    const page = await run(String(Date.parse("2026-12-05T00:00:00Z")), 10);
    expect(page.items.map((e) => [e.subject.id, e.removed])).toEqual([
      ["3", false],
      ["2", false],
      ["1", true],
    ]);
  });
  test("keeps an item that another project still lists", async () => {
    const two = parseConfig({
      org: "acme",
      sources: [
        { project: 1, status: ["Todo"] },
        { project: 2, status: ["Todo"] },
      ],
    });
    const byProject: Record<number, unknown[]> = {
      1: [{ updatedAt: "2026-12-01T00:00:00Z", status: { name: "Todo" }, content: issue(1, "2026-12-01T00:00:00Z") }],
      2: [{ updatedAt: "2026-12-10T00:00:00Z", status: { name: "Done" }, content: issue(1, "2026-12-01T00:00:00Z") }],
    };
    const fetcher: Fetch = async (_url, init) => {
      const { number } = JSON.parse(String(init?.body)).variables as { number: number };
      const nodes = byProject[number] ?? [];
      return Response.json({
        data: { organization: { projectV2: { items: { pageInfo: { hasNextPage: false }, nodes } } } },
      });
    };
    const run = githubPollEvents({ github: createGitHub("t", fetcher), config: two, directory });
    const page = await run(String(Date.parse("2026-12-05T00:00:00Z")), 10);
    expect(page.items.map((e) => [e.subject.id, e.removed])).toEqual([["1", false]]);
    byProject[1] = [];
    const gone = await run(String(Date.parse("2026-12-05T00:00:00Z")), 10);
    expect(gone.items.map((e) => [e.subject.id, e.removed])).toEqual([["1", true]]);
  });
  test("a cut page with recent times resumes inside the overlap", async () => {
    const recent = new Date(Date.now() - 1000).toISOString();
    const older = new Date(Date.now() - 5000).toISOString();
    const rows = [issue(1, older), issue(2, recent)].map((content) => ({ status: { name: "Todo" }, content }));
    const run = githubPollEvents({ github: createGitHub("t", reply(rows)), config, directory });
    const page = await run("0", 1);
    expect(Number(page.next)).toBeLessThan(Date.parse(recent));
  });
  test("refuses a search source", async () => {
    const searching = parseConfig({ org: "acme", sources: [{ search: "is:open" }] });
    const run = githubPollEvents({ github: createGitHub("t", reply([])), config: searching, directory });
    await expect(run(null, 1)).rejects.toThrow("search source");
    await expect(run(null, 1)).rejects.toBeInstanceOf(CapabilityError);
  });
  test("refuses a cursor that is not a time", async () => {
    await expect(poll()("soon", 1)).rejects.toThrow("not a number");
  });
});
