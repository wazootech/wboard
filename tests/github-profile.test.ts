import { describe, expect, test } from "bun:test";
import { profileProblem } from "@/core/scm/capability.ts";
import { isTransient, TransientError } from "@/core/scm/transient.ts";
import { GitHubError } from "@/github/client.ts";
import { transitionalDirectory } from "@/github/directory.ts";
import { GITHUB_PROFILE } from "@/github/profile.ts";

function fakeFetch(status: number, body: unknown, calls: string[] = []) {
  return async (url: string) => {
    calls.push(url);
    return new Response(JSON.stringify(body), { status });
  };
}

describe("github profile", () => {
  test("profileProblem accepts the profile", () => {
    expect(profileProblem(GITHUB_PROFILE)).toBeUndefined();
  });
});

describe("transitionalDirectory", () => {
  test("resolve returns a stable ref with one GET per locator", async () => {
    const calls: string[] = [];
    const dir = transitionalDirectory("t", fakeFetch(200, { id: 42 }, calls));
    const a = await dir.resolve("Owner/Repo");
    const b = await dir.resolve("owner/repo");
    expect(a).toBeDefined();
    expect(b).toEqual(a);
    expect(a?.binding.id).toBe("42");
    expect(a?.repo).toMatch(/^repo_/);
    expect(calls).toHaveLength(1);
    expect(a && dir.locatorOf(a)).toBe("owner/repo");
  });

  test("a missing repository resolves to undefined", async () => {
    expect(await transitionalDirectory("t", fakeFetch(404, {})).resolve("a/b")).toBeUndefined();
  });

  test("a server error is transient and carries no token", async () => {
    const dir = transitionalDirectory("secret-token", fakeFetch(502, {}));
    const err = await dir.resolve("a/b").catch((e: unknown) => e);
    expect(isTransient(err)).toBe(true);
    expect(err).toBeInstanceOf(TransientError);
    expect(String((err as Error).message)).not.toContain("secret-token");
  });

  test("a locator that is not owner/repo sends no request", async () => {
    const calls: string[] = [];
    const dir = transitionalDirectory("t", fakeFetch(200, { id: 1 }, calls));
    for (const bad of ["a/../../user", "a/%2e%2e/x", "a/b?x", "a/b#f", "a/..", "a/.", "a", "/b"]) {
      expect(await dir.resolve(bad)).toBeUndefined();
    }
    expect(calls).toHaveLength(0);
  });

  test("a rejected request is transient", async () => {
    const dir = transitionalDirectory("t", () => Promise.reject(new Error("offline")));
    const err = await dir.resolve("a/b").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransientError);
  });

  test("a body that is not JSON is a GitHubError", async () => {
    const dir = transitionalDirectory("t", async () => new Response("<html>", { status: 200 }));
    const err = await dir.resolve("a/b").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHubError);
  });

  test("a failed lookup is retried and a 404 is not remembered", async () => {
    const statuses = [502, 404, 200];
    let n = 0;
    const dir = transitionalDirectory(
      "t",
      async () => new Response(JSON.stringify({ id: 7 }), { status: statuses[n++] }),
    );
    await dir.resolve("a/b").catch(() => undefined);
    expect(await dir.resolve("a/b")).toBeUndefined();
    expect((await dir.resolve("a/b"))?.binding.id).toBe("7");
    expect(n).toBe(3);
  });

  test("concurrent resolves share one request", async () => {
    const calls: string[] = [];
    const dir = transitionalDirectory("t", fakeFetch(200, { id: 5 }, calls));
    const [a, b] = await Promise.all([dir.resolve("a/b"), dir.resolve("a/b")]);
    expect(a).toEqual(b);
    expect(calls).toHaveLength(1);
  });

  test("locatorOf is undefined for a ref the directory never made", async () => {
    const dir = transitionalDirectory("t", fakeFetch(200, { id: 5 }));
    const other = await transitionalDirectory("t", fakeFetch(200, { id: 5 })).resolve("a/b");
    expect(other && dir.locatorOf(other)).toBeUndefined();
  });

  test("the request carries an abort signal", async () => {
    let signal: AbortSignal | null | undefined;
    const dir = transitionalDirectory("t", async (_url, init) => {
      signal = init.signal;
      return new Response(JSON.stringify({ id: 1 }));
    });
    await dir.resolve("a/b");
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  test("a body stream that errors is transient", async () => {
    const body = new ReadableStream({ start: (c) => c.error(new Error("reset")) });
    const dir = transitionalDirectory("t", async () => new Response(body, { status: 200 }));
    const err = await dir.resolve("a/b").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransientError);
  });

  test("a renamed repository keeps one ref", async () => {
    const dir = transitionalDirectory("t", fakeFetch(200, { id: 9 }));
    const a = await dir.resolve("old/name");
    const b = await dir.resolve("new/name");
    expect(b?.repo).toBe(a?.repo);
  });

  test.each([
    [403, true],
    [429, true],
    [500, true],
    [401, false],
    [422, false],
  ])("status %d: transient is %p, and no token leaks", async (status, transient) => {
    const dir = transitionalDirectory("secret-token", fakeFetch(status, {}));
    const err = await dir.resolve("a/b").catch((e: unknown) => e);
    expect(isTransient(err)).toBe(transient);
    if (!transient) expect(err).toBeInstanceOf(GitHubError);
    expect((err as Error).message).not.toContain("secret-token");
    expect(JSON.stringify(err)).not.toContain("secret-token");
  });

  test("a 200 without a numeric id is a GitHubError", async () => {
    const dir = transitionalDirectory("t", fakeFetch(200, { id: "x" }));
    expect(await dir.resolve("a/b").catch((e: unknown) => e)).toBeInstanceOf(GitHubError);
  });
});
