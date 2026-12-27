import { fromGitHub } from "@/core/scm/note.ts";
import { Said } from "@/core/scm/transient.ts";
import { spawnSync } from "node:child_process";
import type { Fetch } from "@/core/fetch.ts";
import { which } from "@/core/proc/which.ts";

/** GitHubError is a failed GitHub API call. It never includes the token. */
export class GitHubError extends Said {}

/** githubToken returns GITHUB_TOKEN or GH_TOKEN, or asks the gh CLI for the signed-in token. */
export function githubToken(): string {
  const fromEnv = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  if (fromEnv) return fromEnv;
  const gh = which("gh");
  const result = gh
    ? spawnSync(gh, ["auth", "token"], {
        stdio: ["ignore", "pipe", "ignore"],
        encoding: "utf8",
        shell: false,
        windowsHide: true,
      })
    : undefined;
  const token = result?.stdout?.trim() ?? "";
  if (!result || result.status !== 0 || !token) {
    throw new GitHubError("no GitHub token: set GITHUB_TOKEN, or sign in with `gh auth login`");
  }
  return token;
}

/** GitHub runs GraphQL queries with one token. */
export interface GitHub {
  graphql(query: string, variables: Record<string, unknown>): Promise<unknown>;
}

/** TEAM_FRAGMENT is the query part that needs `read:org` on a classic token; without it GitHub rejects the query. */
export const TEAM_FRAGMENT = "... on Team { combinedSlug }";

const withoutTeams = (query: string): string => query.replaceAll(` ${TEAM_FRAGMENT}`, "").replaceAll(TEAM_FRAGMENT, "");

/** createGitHub returns a GraphQL client for api.github.com. */
export function createGitHub(token: string, fetcher: Fetch = fetch): GitHub {
  // Once a query works only without its team fields, every later query is sent without them.
  let teamsDenied = false;
  const send = async (query: string, variables: Record<string, unknown>): Promise<unknown> => {
    if (teamsDenied) query = withoutTeams(query);
    const response = await fetcher("https://api.github.com/graphql", {
      method: "POST",
      headers: { authorization: `bearer ${token}`, "content-type": "application/json", "user-agent": "wboard" },
      body: JSON.stringify({ query, variables }),
    }).catch((cause: unknown) => {
      throw fromGitHub(cause);
    });
    if (!response.ok) throw new GitHubError(`GitHub GraphQL returned HTTP ${response.status}`);
    const body: unknown = await response.json().catch((cause: unknown) => {
      if (cause instanceof SyntaxError) throw new GitHubError("GitHub GraphQL returned an unreadable reply");
      throw fromGitHub(cause);
    });
    if (typeof body !== "object" || body === null) throw new GitHubError("GitHub GraphQL returned no JSON object");
    const { data, errors } = body as { data?: unknown; errors?: { message?: unknown; type?: unknown }[] };
    // A classic token without `read:org` makes GitHub reject team fields. Ask again without them, so team review
    // requests are just not counted and the board still reads. The same error can be about another scope, such as
    // `read:project`; then this retry fails too, and later queries keep their team fields.
    if (errors?.some((error) => error.type === "INSUFFICIENT_SCOPES") && query.includes(TEAM_FRAGMENT)) {
      const data = await send(withoutTeams(query), variables);
      teamsDenied = true;
      return data;
    }
    // A GitHub App token cannot see items in repos the App is not installed on. GitHub still answers, with those
    // items set to null and a FORBIDDEN error each; skip them so the board shows what the token can see.
    const forbiddenOnly = data != null && errors?.every((error) => error.type === "FORBIDDEN");
    if (Array.isArray(errors) && errors.length > 0 && !forbiddenOnly) {
      throw new GitHubError(`GitHub GraphQL: ${errors.map((error) => String(error.message)).join("; ")}`);
    }
    return data;
  };
  return { graphql: send };
}
