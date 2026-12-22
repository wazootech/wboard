import { describe, expect, test } from "bun:test";
import { ownChange } from "@/core/scm/own-change.ts";
import { isTransient, TransientError } from "@/core/scm/transient.ts";
import { pathsOf } from "@/github/diff-paths.ts";
import { githubReviewReader } from "@/github/review-read.ts";
import { githubSource, offlineDirectory } from "@/github/review-source.ts";
import { DIFF, fakeGitHub, HEAD_SHA } from "./fixtures/fake-github.ts";

async function read(options = {}, token?: string) {
  const { fetcher, calls } = fakeGitHub(options);
  const source = githubSource({ fetch: fetcher, ...(token && { token }) });
  const repo = await source.directory.resolve("acme/app");
  if (!repo) throw new Error("no repo");
  return { source, repo, calls };
}

describe("githubReviewReader", () => {
  test("readChange maps a pull request to a view pinned at its head", async () => {
    const { source, repo } = await read();
    const view = await source.reader.readChange({ repo, id: "9" });
    expect(view).toMatchObject({ status: "open", source: "wboard-7", target: "main", targetIsDefault: true });
    expect(view.pin.head.id).toBe(HEAD_SHA);
    expect(view.pin.patch).toBeNull();
    expect(view.evaluation.review.state).toBe("unknown");
    expect(() => ownChange(view, "acme/app#7")).not.toThrow();
    expect(() => ownChange(view, "acme/app#8")).toThrow("the pull request is not from wboard-8");
  });

  test("readPatch returns the diff and the paths it touches", async () => {
    const { source, repo } = await read();
    const view = await source.reader.readChange({ repo, id: "9" });
    const patch = await source.reader.readPatch(view.pin);
    expect(patch.text).toBe(DIFF);
    expect(patch.paths).toEqual(["src/x.ts"]);
  });

  test("a rate limit is transient, and the token is not in the error", async () => {
    const { source, repo } = await read({ status: 403 }, "secret-token");
    const error = await source.reader.readChange({ repo, id: "9" }).catch((e: unknown) => e);
    expect(isTransient(error)).toBe(true);
    expect(JSON.stringify(error) + String((error as Error).message)).not.toContain("secret-token");
  });

  test("a 403 body is not in the error message", async () => {
    const fetcher = async () => new Response("rate limited for account 12345 from 10.0.0.1", { status: 403 });
    const directory = offlineDirectory();
    const reader = githubReviewReader({ fetch: fetcher, directory });
    const repo = await directory.resolve("acme/app");
    if (!repo) throw new Error("no repo");
    const error = await reader.readChange({ repo, id: "9" }).catch((e: unknown) => e);
    expect((error as Error).message).toBe("GitHub returned HTTP 403 for /pulls/9");
  });

  test("statuses and failures map to transient or not", async () => {
    for (const [status, transient] of [
      [429, true],
      [500, true],
      [503, true],
      [401, false],
      [422, false],
    ] as const) {
      const { source, repo } = await read({ status });
      const error = await source.reader.readChange({ repo, id: "9" }).catch((e: unknown) => e);
      expect(isTransient(error)).toBe(transient);
    }
    const directory = offlineDirectory();
    const down = githubReviewReader({
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
      directory,
    });
    const repo = await directory.resolve("acme/app");
    if (!repo) throw new Error("no repo");
    expect(await down.readChange({ repo, id: "9" }).catch((e: unknown) => e)).toBeInstanceOf(TransientError);
  });

  test("a body that fails partway is transient", async () => {
    const broken = new Response(
      new ReadableStream({
        pull() {
          throw new Error("connection reset");
        },
      }),
    );
    const directory = offlineDirectory();
    const reader = githubReviewReader({ fetch: async () => broken, directory });
    const repo = await directory.resolve("acme/app");
    if (!repo) throw new Error("no repo");
    expect(await reader.readChange({ repo, id: "9" }).catch((e: unknown) => e)).toBeInstanceOf(TransientError);
  });

  test("unknown mergeability and a missing changed_files are unknown facts", async () => {
    const { source, repo } = await read({ pull: { mergeable: null, changed_files: undefined } });
    const view = await source.reader.readChange({ repo, id: "9" });
    expect(view.evaluation.mergeable.state).toBe("unknown");
    expect(view.changedCount.state).toBe("unknown");
  });

  test("pathsOf reads quoted paths and renames, and throws on a header it cannot read", () => {
    const quoted = 'diff --git "a/caf\\303\\251.ts" "b/caf\\303\\251.ts"\n+x\ndiff --git a/old.ts b/new.ts\n';
    expect(pathsOf(quoted)).toEqual(["café.ts", "old.ts", "new.ts"]);
    expect(() => pathsOf("diff --git garbage")).toThrow("a diff header could not be read");
  });

  test("a missing pull request is not transient", async () => {
    const { source, repo } = await read({ status: 404 });
    const error = await source.reader.readChange({ repo, id: "9" }).catch((e: unknown) => e);
    expect(isTransient(error)).toBe(false);
  });
});
