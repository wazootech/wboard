import { expect, test } from "bun:test";
import { isTransient } from "@/core/scm/transient.ts";
import { readBaseChanges } from "@/github/base-changes.ts";

const ref = { owner: "o", repo: "r", number: 1 };
function reader(body: unknown, status = 200) {
  const calls: string[] = [];
  const fetch = (async (url: string) => {
    calls.push(url);
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof globalThis.fetch;
  return { read: { fetch }, calls };
}

test("lists the changed paths, with renames under both names", async () => {
  const { read, calls } = reader({
    status: "ahead",
    total_commits: 1,
    files: [{ filename: "a.ts" }, { filename: "n.ts", previous_filename: "o.ts" }],
  });
  const result = await readBaseChanges(read, ref, "x", "y");
  expect(result).toEqual({ paths: ["a.ts", "n.ts", "o.ts"], cut: false });
  expect(calls[0]).toContain("/repos/o/r/compare/x...y");
});

test("a list of 300 files or a list that fell short is cut", async () => {
  const many = Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}` }));
  const full = reader({ status: "ahead", total_commits: 1, files: many }).read;
  expect((await readBaseChanges(full, ref, "x", "y")).cut).toBe(true);
  const short = reader({ status: "ahead", total_commits: 2, files: [] }).read;
  expect((await readBaseChanges(short, ref, "x", "y")).cut).toBe(true);
});

test("a base that is behind or diverged from syncBase, or has no status, is cut", async () => {
  for (const status of ["behind", "diverged", undefined]) {
    const { read } = reader({ status, total_commits: 0, files: [] });
    expect((await readBaseChanges(read, ref, "x", "y")).cut).toBe(true);
  }
});

test("a tip equal to syncBase makes no call", async () => {
  const { read, calls } = reader({});
  expect(await readBaseChanges(read, ref, "x", "x")).toEqual({ paths: [], cut: false });
  expect(calls.length).toBe(0);
});

test("a read failure throws", async () => {
  await expect(readBaseChanges(reader({}, 500).read, ref, "x", "y")).rejects.toThrow();
});

const commit = (sha: string, tree: string) => ({ sha, commit: { tree: { sha: tree } } });
const empty = { status: "ahead", total_commits: 1, files: [], base_commit: commit("x", "t1") };

test("a moved base is cut unless GitHub counts its commits (#365)", async () => {
  for (const total_commits of [undefined, "1", 0]) {
    for (const files of [[], [{ filename: "a" }]]) {
      const { read } = reader({ status: "ahead", total_commits, files });
      expect((await readBaseChanges(read, ref, "x", "y")).cut).toBe(true);
    }
  }
});

test("one empty commit, the tip with the same tree, changed nothing; anything less proves nothing (#365)", async () => {
  const same = reader({ ...empty, commits: [commit("y", "t1")] }).read;
  expect(await readBaseChanges(same, ref, "x", "y")).toEqual({ paths: [], cut: false });
  const unproven = [
    { ...empty, commits: [commit("y", "t2")] },
    { ...empty, commits: [commit("z", "t1")] },
    { ...empty, commits: [null] },
    { ...empty, total_commits: 2, commits: [commit("y", "t1")] },
    { ...empty, base_commit: null, commits: [{ sha: "y", commit: null }] },
  ];
  for (const body of unproven) expect((await readBaseChanges(reader(body).read, ref, "x", "y")).cut).toBe(true);
});

test("a null answer or file entry is a bad shape, not a transient failure (#365)", async () => {
  for (const body of [null, { status: "ahead", total_commits: 1, files: [null] }]) {
    const error = await readBaseChanges(reader(body).read, ref, "x", "y").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(isTransient(error)).toBe(false);
  }
});

test("a counted, listed comparison of a base that is not ahead is still cut (#365)", async () => {
  for (const status of ["diverged", "behind"]) {
    const { read } = reader({ status, total_commits: 1, files: [{ filename: "a" }] });
    expect((await readBaseChanges(read, ref, "x", "y")).cut).toBe(true);
  }
});
