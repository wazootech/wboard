import { expect, test } from "bun:test";
import { createGitHub, GitHubError, type Fetch } from "@/github/client.ts";

test("reports GraphQL errors without the token", async () => {
  const fetcher = (async () => Response.json({ errors: [{ message: "Bad query" }] })) as unknown as Fetch;
  const failure = createGitHub("secret-token", fetcher)
    .graphql("q", {})
    .catch((error: unknown) => error);
  expect(await failure).toBeInstanceOf(GitHubError);
  expect(String(await failure)).not.toContain("secret-token");
});
