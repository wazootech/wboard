import { githubRepoReader } from "@/github/repo-reader.ts";
import { describe, expect, spyOn, test } from "bun:test";
import { bindMaterial } from "@/backend/review-policy/bind.ts";
import { readFacts } from "@/backend/review-policy/facts.ts";
import { DIFF_MAX, readMaterial } from "@/backend/review-policy/material.ts";
import type { ReviewRecord } from "@/backend/review-policy/record.ts";
import type { Fetch } from "@/core/fetch.ts";
import { fakeGitHub, HEAD_SHA, isFileList } from "./fixtures/fake-github.ts";
import { PR, TASK } from "./fixtures/review-world.ts";

const SENTINEL = "SENTINEL-DIFF-TEXT";

/** worldOf makes `n` changed files, each a one-line addition of `line` padded to `pad` characters, and their diff. */
function worldOf(n: number, line = "x", pad = 0) {
  const names = Array.from({ length: n }, (_, i) => `src/f${String(i).padStart(3, "0")}.ts`);
  const files = names.map((filename, i) => ({ filename, sha: String(i).padStart(40, "0") }));
  const diff = names
    .map(
      (name) =>
        `diff --git a/${name} b/${name}\nindex 1111111..2222222 100644\n--- a/${name}\n+++ b/${name}\n@@ -0,0 +1 @@\n+${line}${"y".repeat(pad)}\n`,
    )
    .join("");
  return { files, diff };
}

const review: ReviewRecord = { pullRequest: PR, round: 1, writer: "ws_1", head: HEAD_SHA, truncated: false };
const filesCalls = (calls: { url: string }[]) => calls.filter((c) => isFileList(c.url)).length;

describe("patch identity on reviews (shadow)", () => {
  test("material and facts agree for an unchanged pull request, and differ after a one-line push", async () => {
    const world = worldOf(2);
    const a = fakeGitHub(world);
    const material = await readMaterial(TASK, 9, githubRepoReader({ fetch: a.fetcher }));
    const facts = await readFacts(githubRepoReader({ fetch: a.fetcher }), TASK, review);
    expect(material.patchIdentity).toMatch(/^wbdiff-v1:sha256:/);
    expect(facts.patchIdentity).toBe(material.patchIdentity);
    const pushed = fakeGitHub({ ...worldOf(2, "z") });
    const after = await readFacts(githubRepoReader({ fetch: pushed.fetcher }), TASK, review);
    expect(after.patchIdentity).not.toBe(material.patchIdentity);
    expect(after.syncHash).toBeDefined();
  });

  test("a head that moves while the files are listed leaves the identity off (#326)", async () => {
    const { fetcher } = fakeGitHub(worldOf(2));
    let listed = false;
    const moved: Fetch = async (input, init) => {
      const response = await fetcher(input, init);
      const path = new URL(String(input)).pathname;
      if (isFileList(String(input))) listed = true;
      if (!listed || !path.endsWith("/pulls/9")) return response;
      const pull = (await response.json()) as { head: { sha: string } };
      return Response.json({ ...pull, head: { ...pull.head, sha: "e".repeat(40) } });
    };
    const material = await readMaterial(TASK, 9, githubRepoReader({ fetch: moved }));
    expect(material.headSha).toBe(HEAD_SHA);
    expect([material.patchIdentity, material.files, material.syncBase]).toEqual([undefined, undefined, undefined]);
  });

  test("review start takes blob shas from the head's own commit, not the pull request's list (#326)", async () => {
    const world = worldOf(1);
    const atHead = [{ ...world.files[0]!, sha: "9".repeat(40) }];
    const { fetcher } = fakeGitHub({ ...world, commitFiles: { [HEAD_SHA]: atHead } });
    expect((await readMaterial(TASK, 9, githubRepoReader({ fetch: fetcher }))).files).toEqual([
      { path: atHead[0]!.filename, sha: atHead[0]!.sha },
    ]);
  });

  test("the identity comes from the full diff, while the reviewer's diff and covered are cut", async () => {
    const world = worldOf(10, "x", 10_000);
    const { fetcher } = fakeGitHub(world);
    const material = await readMaterial(TASK, 9, githubRepoReader({ fetch: fetcher }));
    expect(material.diffCut).toBe(true);
    expect(material.diff.length).toBe(DIFF_MAX);
    const facts = await readFacts(githubRepoReader({ fetch: fetcher }), TASK, review);
    expect(material.patchIdentity).toBeDefined();
    expect(material.patchIdentity).toBe(facts.patchIdentity);
    expect(material.covered?.length).toBeGreaterThan(0);
    expect(material.covered?.length).toBeLessThan(10);
  });

  test("an uncut diff stores no covered list; a cut issue gives no identity", async () => {
    const { fetcher } = fakeGitHub(worldOf(1));
    expect((await readMaterial(TASK, 9, githubRepoReader({ fetch: fetcher }))).covered).toBeUndefined();
    const cutIssue = fakeGitHub({ ...worldOf(1), body: "x".repeat(30_000) });
    const material = await readMaterial(TASK, 9, githubRepoReader({ fetch: cutIssue.fetcher }));
    expect(material.patchIdentity).toBeUndefined();
    expect(bindMaterial(review, material).patchIdentity).toBeUndefined();
  });

  test("a review with no changed-file list is bound without a sync hash, and without a failure (#326)", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const material = { title: "", body: "", diff: "", headSha: HEAD_SHA, issueCut: false, diffCut: false };
    expect(bindMaterial(review, material).syncHash).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  test("a failing file list leaves the identity off and the material readable", async () => {
    const { fetcher } = fakeGitHub(worldOf(1));
    const broken: Fetch = (url, init) =>
      isFileList(url) ? Promise.resolve(new Response("no", { status: 500 })) : fetcher(url, init);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const material = await readMaterial(TASK, 9, githubRepoReader({ fetch: broken }));
    const bound = bindMaterial(review, material);
    expect(material.headSha).toBe(HEAD_SHA);
    expect(bound).toEqual({ ...review, head: HEAD_SHA, truncated: false, diffCut: false, issueCut: false });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  test("review start reads the file list in one comparison, and the base branch once", async () => {
    for (const n of [1, 101, 300]) {
      const { fetcher, calls } = fakeGitHub(worldOf(n));
      const material = await readMaterial(TASK, 9, githubRepoReader({ fetch: fetcher }));
      expect(filesCalls(calls)).toBe(1);
      // The pull request is read twice: again after the reads, to see that its head did not move (#326).
      expect(calls.length).toBe(6);
      expect(material.patchIdentity).toBeDefined();
    }
  });

  test("more than 300 files gives no identity", async () => {
    const { fetcher } = fakeGitHub(worldOf(301));
    expect((await readMaterial(TASK, 9, githubRepoReader({ fetch: fetcher }))).patchIdentity).toBeUndefined();
  });

  test("a record with the new fields round trips, and an old record reads without them", () => {
    const full: ReviewRecord = {
      ...review,
      patchIdentity: "wbdiff-v1:sha256:ab",
      baseSha: "b",
      syncHash: "h",
      covered: ["a"],
    };
    expect(JSON.parse(JSON.stringify(full))).toEqual(full);
    const old = JSON.parse(JSON.stringify(review)) as ReviewRecord;
    expect(old.patchIdentity).toBeUndefined();
    expect(old.covered).toBeUndefined();
  });

  test("a cut diff with more than 100 renames stores no covered list", async () => {
    const n = 290;
    const names = Array.from({ length: n }, (_, i) => `src/f${String(i).padStart(3, "0")}.ts`);
    const diff = names
      .map(
        (name) =>
          `diff --git a/old/${name} b/${name}\nsimilarity index 100%\nrename from old/${name}\nrename to ${name}\n` +
          `diff --git a/z${name} b/z${name}\nindex 1111111..2222222 100644\n--- a/z${name}\n+++ b/z${name}\n@@ -0,0 +1 @@\n+${"y".repeat(300)}\n`,
      )
      .join("");
    const files = names.map((filename) => ({
      filename,
      previous_filename: `old/${filename}`,
      sha: "e".repeat(40),
      status: "renamed",
    }));
    const { fetcher } = fakeGitHub({ files, diff });
    const material = await readMaterial(TASK, 9, githubRepoReader({ fetch: fetcher }));
    expect(material.diffCut).toBe(true);
    expect(material.covered).toBeUndefined();
    expect(material.patchIdentity).toBeUndefined();
  });

  test("the review start adds one tree read for a rename", async () => {
    const diff = "diff --git a/a.ts b/b.ts\nsimilarity index 100%\nrename from a.ts\nrename to b.ts\n";
    const files = [{ filename: "b.ts", previous_filename: "a.ts", sha: "e".repeat(40), status: "renamed" }];
    const { fetcher, calls } = fakeGitHub({ files, diff, tree: [{ path: "b.ts", mode: "100644" }] });
    await readMaterial(TASK, 9, githubRepoReader({ fetch: fetcher }));
    expect(calls.filter((c) => c.url.includes("/git/trees/"))).toHaveLength(1);
  });

  test("no stored field or log line holds the diff text", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const failing = fakeGitHub(worldOf(2, SENTINEL));
    const broken: Fetch = (url, init) =>
      isFileList(url) ? Promise.resolve(new Response("no", { status: 500 })) : failing.fetcher(url, init);
    await readMaterial(TASK, 9, githubRepoReader({ fetch: broken }));
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SENTINEL);
    const { fetcher } = fakeGitHub(worldOf(2, SENTINEL));
    const material = await readMaterial(TASK, 9, githubRepoReader({ fetch: fetcher }));
    expect(material.diff).toContain(SENTINEL);
    expect(JSON.stringify(bindMaterial(review, material))).not.toContain(SENTINEL);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SENTINEL);
    warn.mockRestore();
  });

  test("reviewer.ts holds no more than 120 code lines", async () => {
    const source = await Bun.file(new URL("../src/backend/review-policy/reviewer.ts", import.meta.url)).text();
    const code = source.split("\n").filter((l) => {
      const t = l.trim();
      return t !== "" && !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*") && !t.startsWith("import ");
    });
    expect(code.length).toBeLessThanOrEqual(120);
  });
});
