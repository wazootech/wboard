import { githubRepoReader } from "@/github/repo-reader.ts";
import { expect, test } from "bun:test";
import type { RunRecord } from "@/core/run.ts";
import { livePatch } from "@/hosted/waiver-live.ts";
import { fakeGitHub, HEAD_SHA } from "./fixtures/fake-github.ts";
import { BASE_SHA, waiverWorld } from "./fixtures/waiver-world.ts";

test("a waiver's changed files are compared with the pull request's base, not another commit (#326)", async () => {
  const w = await waiverWorld();
  expect((await w.send("settlement-waiver")).status).toBe(200);
  expect(w.gh.urls.filter((url) => url.endsWith("?per_page=1"))).toEqual([
    `/repos/acme/app/compare/${BASE_SHA}...${w.gh.head}?per_page=1`,
  ]);
});

const run = { task: "acme/app#7", done: "https://github.com/acme/app/pull/9" } as RunRecord;
const own = { ref: "wboard-7", repo: { full_name: "acme/app" } };

test("a pull request that is not the writer's own is refused with core's messages, after one read (#365)", async () => {
  const fork = { ...own, sha: HEAD_SHA, repo: { full_name: "eve/app" } };
  const cases: [Record<string, unknown>, string][] = [
    [{ state: "closed", head: fork }, "the pull request is not open"],
    [
      { base: { sha: "b", ref: "dev", repo: { full_name: "acme/app", default_branch: "main" } }, head: fork },
      "the pull request does not target the default branch",
    ],
    [{ head: fork }, "the pull request comes from a fork"],
    [{ head: { ...own, sha: HEAD_SHA, ref: "other" } }, "the pull request is not from wboard-7"],
  ];
  for (const [pull, why] of cases) {
    const gh = fakeGitHub({ pull });
    await expect(livePatch(run, githubRepoReader({ fetch: gh.fetcher, token: "t" }))).rejects.toThrow(
      `no live patch identity: ${why}`,
    );
    expect(gh.calls).toHaveLength(1);
  }
});

test("a failed read of the pull request keeps GitHub's status in the refusal (#365)", async () => {
  const gh = fakeGitHub({ status: 502 });
  await expect(livePatch(run, githubRepoReader({ fetch: gh.fetcher, token: "t" }))).rejects.toThrow(
    "no live patch identity: GitHub returned HTTP 502 for /pulls/9",
  );
});
