import { describe, expect, test } from "bun:test";
import { parseConfig } from "@/config/parse.ts";
import { GITHUB } from "@/core/scm/github.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import { createGitHub, type Fetch } from "@/github/client.ts";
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
  test("a cursor reads nothing and an unknown scope refuses", async () => {
    const list = githubListWorkItems({ github: createGitHub("t", reply([])), config, directory });
    expect(await list({ scope: "0", limit: 1, changedSince: null }, "x")).toEqual({ items: [], next: null });
    await expect(list({ scope: "3", limit: 1, changedSince: null }, null)).rejects.toThrow("no source");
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
  test("a full page resumes at its last event", async () => {
    const page = await poll()("0", 1);
    expect(page.items).toHaveLength(1);
    expect(page.next).toBe(String(page.items[0]?.at));
  });
  test("refuses a cursor that is not a time", async () => {
    await expect(poll()("soon", 1)).rejects.toThrow("not a time");
  });
});
