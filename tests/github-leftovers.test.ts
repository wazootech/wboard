import { afterEach, expect, test } from "bun:test";
import { assignIfFree } from "@/commands/claim.ts";
import { viewerLogin } from "@/commands/next.ts";
import { parseConfig } from "@/config/parse.ts";
import type { Fetch } from "@/core/fetch.ts";
import { GITHUB } from "@/core/scm/github.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import { createGitHub, GitHubError } from "@/github/client.ts";
import { githubListWorkItems, githubPollEvents, type ListDeps } from "@/github/list.ts";

const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
});
const answer = (fetch: Fetch) => {
  globalThis.fetch = fetch as typeof globalThis.fetch;
};

const REPO: RepoRef = { repo: "repo_00000000-0000-4000-8000-000000000001", binding: { provider: GITHUB, id: "42" } };

/** deps lists a project whose items are issues updated at `times`, with the config's field names when given. */
function deps(times: string[], fields?: Record<string, string>): ListDeps {
  const nodes = times.map((updatedAt, i) => ({
    status: { name: "Todo" },
    priority: { name: "P0" },
    content: {
      __typename: "Issue",
      number: i + 1,
      title: "x",
      url: `https://github.com/acme/app/issues/${i + 1}`,
      updatedAt,
      issueState: "OPEN",
      repository: { nameWithOwner: "acme/app", databaseId: 42 },
      assignees: { nodes: [] },
      labels: { nodes: [] },
      closedByPullRequestsReferences: { nodes: [] },
    },
  }));
  const reply: Fetch = async () =>
    Response.json({ data: { organization: { projectV2: { items: { pageInfo: { hasNextPage: false }, nodes } } } } });
  return {
    github: createGitHub("t", reply),
    config: parseConfig({ org: "acme", sources: [{ project: 1, status: ["Todo"] }], ...(fields && { fields }) }),
    directory: { resolve: async () => REPO, locatorOf: () => "acme/app" },
  };
}

test("a page that reaches the last minute takes the rest, so none waits behind a cursor that cannot move (#365)", async () => {
  const at = (ago: number) => new Date(Date.now() - ago).toISOString();
  const poll = githubPollEvents(deps([at(20_000), at(10_000), at(1_000)]));
  const since = String(Date.now() - 30_000);
  const page = await poll(since, 1);
  expect(page.items.map((event) => event.subject.id)).toEqual(["1", "2", "3"]);
  expect(page.next).toBe(since);
});

test("listed fields carry the config's own field names (#365)", async () => {
  const list = githubListWorkItems(deps(["2026-12-10T00:00:00Z"], { status: "Stage", priority: "Rank" }));
  const page = await list({ scope: "0", limit: 1, changedSince: null }, null);
  expect(page.items[0]?.fields).toEqual({ Stage: "Todo", Rank: "P0" });
});

test("a viewer with a login and no numeric ID is still named (#365)", async () => {
  answer(async () => Response.json({ data: { viewer: { login: "ada" } } }));
  expect(await viewerLogin("t")).toBe("ada");
});

test("a reply that is not JSON is not reported as a network error (#365)", async () => {
  answer(async () => new Response("<html>"));
  expect(await assignIfFree("t", "acme/app#7", "ada")).toBe(
    "could not read acme/app#7 to assign it (an unreadable reply)",
  );
});

test("`next` reports a reply that is not JSON as a GitHub failure, which the CLI prints (#365)", async () => {
  answer(async () => new Response("<html>"));
  await expect(viewerLogin("t")).rejects.toBeInstanceOf(GitHubError);
  await expect(viewerLogin("t")).rejects.toThrow("GitHub GraphQL returned an unreadable reply");
});
