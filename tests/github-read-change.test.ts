import { describe, expect, test } from "bun:test";
import { ownChange } from "@/core/scm/own-change.ts";
import { isTransient } from "@/core/scm/transient.ts";
import { githubSource } from "@/github/review-source.ts";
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

  test("a missing pull request is not transient", async () => {
    const { source, repo } = await read({ status: 404 });
    const error = await source.reader.readChange({ repo, id: "9" }).catch((e: unknown) => e);
    expect(isTransient(error)).toBe(false);
  });
});
