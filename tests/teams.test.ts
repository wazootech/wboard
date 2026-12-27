import { expect, test } from "bun:test";
import type { Fetch } from "@/core/fetch.ts";
import { createGitHub, TEAM_FRAGMENT } from "@/github/client.ts";
import { SEARCH_QUERY } from "@/github/queries.ts";
import { viewerTeams } from "@/github/teams.ts";
import { handle } from "@/web/server.ts";

const teamsOf = (fetcher: Fetch) => viewerTeams("t", fetcher);

test("viewerTeams lower-cases org/slug and skips malformed entries", async () => {
  const body = [{ slug: "Core", organization: { login: "Acme" } }, { slug: "x" }, null];
  expect(await teamsOf(async () => Response.json(body))).toEqual(["acme/core"]);
  expect(await teamsOf(async () => Response.json({ not: "a list" }))).toEqual([]);
});

test("viewerTeams gives [] on a bad status, a throw, and an abort", async () => {
  expect(await teamsOf(async () => new Response("no", { status: 403 }))).toEqual([]);
  expect(
    await teamsOf(async () => {
      throw new Error("down");
    }),
  ).toEqual([]);
  expect(
    await teamsOf(async () => {
      throw new DOMException("timed out", "TimeoutError");
    }),
  ).toEqual([]);
});

test("viewerTeams sends a timeout signal", async () => {
  let signal: AbortSignal | null | undefined;
  await teamsOf(async (_url, init) => ((signal = init.signal), Response.json([])));
  expect(signal).toBeInstanceOf(AbortSignal);
});

test("the page carries the viewer's teams in wboard-teams, and survives a failing lookup", async () => {
  const board = async () => [];
  const page = async (teams?: () => Promise<string[]>) =>
    (await handle(new Request("http://x/"), { board, teams })).text();
  expect(await page(async () => ["acme/core", "acme/ops"])).toContain(
    'name="wboard-teams" content="acme/core,acme/ops"',
  );
  expect(await page()).toContain('name="wboard-teams" content=""');
  const broken = async (): Promise<string[]> => {
    throw new Error("down");
  };
  expect(await page(broken)).toContain('name="wboard-teams" content=""');
});

test("a query is retried without the Team fragment when the token lacks read:org", async () => {
  const sent: string[] = [];
  const github = createGitHub("t", async (_url, init) => {
    const { query } = JSON.parse(String(init.body)) as { query: string };
    sent.push(query);
    return query.includes("Team")
      ? Response.json({ data: null, errors: [{ type: "INSUFFICIENT_SCOPES", message: "needs read:org" }] })
      : Response.json({ data: { ok: true } });
  });
  expect(await github.graphql("{ a ... on User { login } ... on Team { combinedSlug } }", {})).toEqual({ ok: true });
  expect(sent).toHaveLength(2);
  expect(sent[1]).toBe("{ a ... on User { login } }");
});

test("INSUFFICIENT_SCOPES without a Team fragment still fails", async () => {
  const github = createGitHub("t", async () =>
    Response.json({ data: null, errors: [{ type: "INSUFFICIENT_SCOPES", message: "nope" }] }),
  );
  expect(await github.graphql("{ a }", {}).catch((error: unknown) => String(error))).toContain("nope");
});

test("one retry strips every Team fragment of the real search query, and later queries skip the retry", async () => {
  const sent: string[] = [];
  const github = createGitHub("t", async (_url, init) => {
    const { query } = JSON.parse(String(init.body)) as { query: string };
    sent.push(query);
    return query.includes(TEAM_FRAGMENT)
      ? Response.json({ data: null, errors: [{ type: "INSUFFICIENT_SCOPES", message: "needs read:org" }] })
      : Response.json({ data: { ok: true } });
  });
  expect(SEARCH_QUERY.split(TEAM_FRAGMENT).length).toBeGreaterThan(2);
  expect(await github.graphql(SEARCH_QUERY, {})).toEqual({ ok: true });
  expect(sent).toHaveLength(2);
  expect(sent[1]).not.toContain("Team");
  expect(await github.graphql(SEARCH_QUERY, {})).toEqual({ ok: true });
  expect(sent).toHaveLength(3);
  expect(sent[2]).not.toContain("Team");
});

test("a query that lacks another scope fails without dropping team fields from later queries (#154)", async () => {
  const sent: string[] = [];
  const github = createGitHub("t", async (_url, init) => {
    const { query } = JSON.parse(String(init.body)) as { query: string };
    sent.push(query);
    return query.includes("projectV2")
      ? Response.json({ data: null, errors: [{ type: "INSUFFICIENT_SCOPES", message: "needs read:project" }] })
      : Response.json({ data: { ok: true } });
  });
  const project = await github.graphql(`{ projectV2 { a ${TEAM_FRAGMENT} } }`, {}).catch((e: unknown) => String(e));
  expect(project).toContain("needs read:project");
  expect(sent).toHaveLength(2);
  expect(await github.graphql(SEARCH_QUERY, {})).toEqual({ ok: true });
  expect(sent).toHaveLength(3);
  expect(sent[2]).toBe(SEARCH_QUERY);
});
