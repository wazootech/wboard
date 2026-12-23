import { expect, spyOn, test } from "bun:test";
import { isOrgOwner } from "@/hosted/org-role.ts";
import { githubVerifier } from "@/presence/auth.ts";
import { rememberFailures } from "@/presence/failures.ts";
import { GitHubUnavailable } from "@/presence/unavailable.ts";

const answering = (answer: () => Response) => (async () => answer()) as unknown as typeof globalThis.fetch;
const fails = async (): Promise<never> => {
  throw new GitHubUnavailable();
};

test("one token's failed check holds up no other token", async () => {
  const fetch = (async (_: unknown, init?: RequestInit) => {
    if (new Headers(init?.headers).get("authorization") === "bearer bad") return new Response("", { status: 502 });
    const user = Response.json({ login: "ada", id: 42 });
    return String(_).endsWith("/user") ? user : new Response(null, { status: 204 });
  }) as typeof globalThis.fetch;
  const verify = githubVerifier("acme", fetch);
  await expect(verify("bad")).rejects.toBeInstanceOf(GitHubUnavailable);
  expect(await verify("good")).toBe("ada");
});

test("a failure whose pause has passed is dropped, not kept for ever", async () => {
  let at = 0;
  const remember = rememberFailures(() => at);
  await expect(remember("first", fails)).rejects.toThrow();
  at = 15_000;
  const dropped = spyOn(Map.prototype, "delete");
  try {
    await expect(remember("second", fails)).rejects.toThrow();
    expect(dropped.mock.calls).toContainEqual(["first"]);
  } finally {
    dropped.mockRestore();
  }
});

test.each([
  ["a login that is not text", () => Response.json({ login: 5, id: 42 })],
  ["a body that is not JSON", () => new Response("<html>")],
  ["an empty body", () => Response.json(null)],
])("/user answering %s is no answer", async (_, answer) => {
  // The members read would say yes, so only the answer about the user can stop it.
  const fetch = (async (url: unknown) =>
    String(url).endsWith("/user") ? answer() : new Response(null, { status: 204 })) as typeof globalThis.fetch;
  await expect(githubVerifier("acme", fetch)("t")).rejects.toBeInstanceOf(GitHubUnavailable);
});

test("a bad token on the owner check is a real answer: not an owner", async () => {
  const revoked = answering(() => new Response("", { status: 401 }));
  expect(await isOrgOwner("acme", "t", revoked)).toBe(false);
});
