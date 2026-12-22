import { describe, expect, test } from "bun:test";
import type { RepoRef } from "@/core/scm/types.ts";
import { offlineDirectory } from "@/github/review-source.ts";
import { githubProvider, type GitHubProviderDeps } from "@/github/provider.ts";
import { GITHUB_PROFILE } from "@/github/profile.ts";
import { type FakeGitHubOptions, fakeGitHub, HEAD_SHA, MERGE_SHA } from "./fixtures/fake-github.ts";

const BASE_SHA = "b".repeat(40);

async function world(options: FakeGitHubOptions = {}, deps: Partial<GitHubProviderDeps> = {}) {
  const gh = fakeGitHub(options);
  const directory = offlineDirectory();
  const repo = (await directory.resolve("acme/app")) as RepoRef;
  const provider = githubProvider({ fetch: gh.fetcher, directory, token: "read-secret", ...deps });
  const rev = (id: string) => ({ repo, id });
  const change = { repo, id: "9" };
  const pin = { change, base: rev(BASE_SHA), head: rev(HEAD_SHA), patch: null };
  const paths = () => gh.calls.map((c) => c.url.replace("https://api.github.com/repos/acme/app", ""));
  return { ...provider, gh, repo, rev, change, pin, paths };
}

describe("githubProvider reads", () => {
  test("has GitHub's profile and counts the files in the response that names the head", async () => {
    const w = await world();
    expect(w.profile).toBe(GITHUB_PROFILE);
    const view = await w.read.readChange(w.change);
    expect(view.pin.head.id).toBe(HEAD_SHA);
    expect(view.changedCount).toEqual({ state: "present", value: 1 });
    expect(w.gh.calls).toHaveLength(1);
  });

  test("lists changed files by base and head SHA, never by pull request number (#460)", async () => {
    const files = [{ filename: "new.ts", previous_filename: "old.ts", sha: "f".repeat(40) }];
    const w = await world({ files });
    expect(await w.read.readChangedFiles(w.pin, 1)).toEqual({
      state: "present",
      value: { paths: ["new.ts", "old.ts"], files: [{ path: "new.ts", sha: "f".repeat(40) }] },
    });
    expect(w.paths()).toEqual([`/compare/${BASE_SHA}...${HEAD_SHA}?per_page=1`]);
    expect(w.gh.calls[0]?.headers.authorization).toBe("bearer read-secret");
  });

  test("a list that is short or nameless is unknown, and a failed request throws without the token", async () => {
    const short = await world();
    expect((await short.read.readChangedFiles(short.pin, 2)).state).toBe("unknown");
    const nameless = await world({ files: [{ sha: "f" }] });
    expect((await nameless.read.readChangedFiles(nameless.pin, 1)).state).toBe("unknown");
    const down = await world({ status: 502 });
    const error = await down.read.readChangedFiles(down.pin, 1).catch((e: unknown) => e);
    expect((error as Error).message).toContain("HTTP 502");
    expect(JSON.stringify(error) + (error as Error).message).not.toContain("read-secret");
  });

  test("head tree modes are unknown unless the tree is read, and no paths ask nothing", async () => {
    const w = await world({ tree: [{ path: "a", mode: "120000" }] });
    expect(await w.read.readHeadModes(w.rev(HEAD_SHA), [])).toEqual({ state: "present", value: {} });
    expect(w.gh.calls).toHaveLength(0);
    const found = await w.read.readHeadModes(w.rev(HEAD_SHA), ["a", "b"]);
    expect(found).toEqual({ state: "present", value: { a: "120000" } });
    const down = await world({ treeStatus: 500 });
    expect((await down.read.readHeadModes(down.rev(HEAD_SHA), ["a"])).state).toBe("unknown");
  });

  test("the base branch's tip is unknown when the answer names no commit", async () => {
    const w = await world();
    expect(await w.read.readBranchTip(w.repo, "main")).toEqual({ state: "present", value: w.rev("a".repeat(40)) });
    const bare = await world({ branch: { commit: {} } });
    expect((await bare.read.readBranchTip(bare.repo, "main")).state).toBe("unknown");
    const down = await world({ status: 500 });
    await expect(down.read.readBranchTip(down.repo, "main")).rejects.toThrow("HTTP 500");
  });

  test("base changes keep their cut mark", async () => {
    const w = await world({ baseCompare: { status: "diverged", files: [{ filename: "a" }] } });
    const changes = await w.read.readBaseChanges(w.rev("1".repeat(40)), w.rev("2".repeat(40)));
    expect(changes).toEqual({ paths: ["a"], cut: true });
  });

  test("without a token it reads anonymously, names no actor and lists nothing", async () => {
    const w = await world({}, { token: undefined });
    await w.read.readChange(w.change);
    expect(w.gh.calls[0]?.headers.authorization).toBeUndefined();
    expect((await w.read.readActor()).state).toBe("unknown");
    await expect(w.read.pollEvents(null, 1)).rejects.toThrow("without a token and a board config");
  });
});

describe("githubProvider writes", () => {
  test("merges with the merge credential only, pinned to the checked head", async () => {
    const w = await world({}, { merge: { org: "acme", token: "merge-secret" } });
    await w.read.readChange(w.change);
    const merged = await w.write.merge({ change: w.change, expect: w.rev(HEAD_SHA) });
    expect(merged).toMatchObject({ ok: true, value: { id: MERGE_SHA } });
    expect(w.gh.calls.map((c) => c.headers.authorization)).toEqual(["bearer read-secret", "bearer merge-secret"]);
    expect(JSON.parse(w.gh.calls[1]?.body ?? "{}").sha).toBe(HEAD_SHA);
    expect(JSON.stringify(merged)).not.toContain("merge-secret");
  });

  test("a write with no credential is not granted and asks GitHub nothing", async () => {
    const w = await world();
    const item = { repo: w.repo, kind: "issue", id: "7" } as const;
    const results = [
      await w.write.merge({ change: w.change, expect: w.rev(HEAD_SHA) }),
      await w.write.access(w.repo, ["push_branch"]),
      await w.write.assign({ item, account: "1", handle: "ada", onlyIfFree: true }),
    ];
    for (const result of results) expect(result).toMatchObject({ ok: false, refusal: "not_granted" });
    expect(w.gh.calls).toHaveLength(0);
  });
});
