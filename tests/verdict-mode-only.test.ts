import { githubRepoReader } from "@/github/repo-reader.ts";
import { describe, expect, test } from "bun:test";
import { readFacts } from "@/backend/review-policy/facts.ts";
import type { ReviewRecord } from "@/backend/review-policy/record.ts";
import type { RunRecord } from "@/core/run.ts";
import { syncHashOf } from "@/core/verdict/sync-hash.ts";
import { livePatch } from "@/hosted/waiver-live.ts";
import { DIFF, fakeGitHub, type FakeGitHubOptions, HEAD_SHA } from "./fixtures/fake-github.ts";
import { PR, TASK } from "./fixtures/review-world.ts";
import { AT_NEW_HEAD, ready } from "./fixtures/verdict-gate-world.ts";

/** chmod is a file entry as GitHub really answers a mode-only change (ohmyzsh/ohmyzsh ad203cc9, git/git 12dc0879). */
const chmod = (filename: string) => ({
  sha: null,
  filename,
  status: "modified",
  additions: 0,
  deletions: 0,
  changes: 0,
});
const block = (path: string, ...lines: string[]) => [`diff --git a/${path} b/${path}`, ...lines, ""].join("\n");
const MODE = ["old mode 100755", "new mode 100644"];
const binary = (path: string, ...header: string[]) =>
  block(path, ...header, `Binary files a/${path} and b/${path} differ`);

const review: ReviewRecord = { pullRequest: PR, round: 1, writer: "ws_1", head: HEAD_SHA, truncated: false };
const facts = (options: FakeGitHubOptions) =>
  readFacts(githubRepoReader({ fetch: fakeGitHub(options).fetcher }), TASK, review);

describe("a file with no blob ID (#365)", () => {
  test("a mode-only change keeps its identity and the coverage hash stored for it", async () => {
    for (const paths of [
      ["themes/nicoulaj.zsh-theme"],
      ["t/lib-credential.sh", "t/lib-gpg.sh", "t/lib-log-graph.sh", "t/lib-submodule-update.sh"],
    ]) {
      const read = await facts({ files: paths.map(chmod), diff: paths.map((p) => block(p, ...MODE)).join("") });
      expect(read.patchIdentity).toStartWith("wbdiff-v1:sha256:");
      expect(read.syncHash).toBe(syncHashOf(paths.map((path) => ({ path, sha: null }))));
    }
  });

  test("a mode-only change is reviewed and merged", async () => {
    const r = await ready({ files: [chmod("src/x.ts")], diff: block("src/x.ts", ...MODE) });
    await r.tick();
    expect([r.action()?.outcome, r.merged()]).toEqual(["merge", [HEAD_SHA]]);
  });

  test("a binary edit, with or without a mode change, has no identity and goes to a person", async () => {
    for (const diff of [binary("src/x.ts", "index 1111111..2222222 100644"), binary("src/x.ts", ...MODE)]) {
      expect((await facts({ files: [chmod("src/x.ts")], diff })).patchIdentity).toBeUndefined();
      const r = await ready({ files: [chmod("src/x.ts")], diff });
      await r.tick();
      expect([r.action()?.outcome, r.merged()]).toEqual(["human", []]);
    }
  });

  test("hunks on a file with no blob ID give no identity: no merge, no carry, no waiver", async () => {
    const options = () => ({ files: [chmod("src/x.ts")], diff: DIFF });
    expect((await facts(options())).patchIdentity).toBeUndefined();
    const verdict = await ready(options());
    await verdict.tick();
    expect([verdict.action()?.outcome, verdict.merged()]).toEqual(["human", []]);
    // The same edit re-applied elsewhere in the file, at a rebased head.
    const carried = await ready(options());
    Object.assign(carried.gh.options, { pull: AT_NEW_HEAD, diff: DIFF.replace("@@ -0,0 +1 @@", "@@ -8,0 +9 @@") });
    await carried.tick();
    expect([carried.action()?.outcome, carried.merged(), carried.records().length]).toEqual(["human", [], 1]);
    const run = { task: TASK, done: PR } as RunRecord;
    await expect(
      livePatch(run, githubRepoReader({ fetch: fakeGitHub(options()).fetcher, token: "t" })),
    ).rejects.toThrow("its diff cannot be hashed");
  });

  test("a mode change with an edit needs its blob ID", async () => {
    const diff = block(
      "src/x.ts",
      ...MODE,
      "index 1111111..2222222",
      "--- a/src/x.ts",
      "+++ b/src/x.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b",
    );
    const edited = { ...chmod("src/x.ts"), additions: 1, deletions: 1, changes: 2 };
    expect((await facts({ files: [{ ...edited, sha: "e".repeat(40) }], diff })).patchIdentity).toBeDefined();
    await expect(facts({ files: [edited], diff })).rejects.toThrow("no blob ID");
  });
});
