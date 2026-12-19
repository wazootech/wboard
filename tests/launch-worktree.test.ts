import { describe, expect, test } from "bun:test";
import { ensureWorktree, type Exec } from "@/host/launch.ts";

const launch = { repoDir: "/r", worktree: "/w/x", branch: "wboard-1" };

function fake(known: string[], failFetch = false) {
  const calls: string[][] = [];
  const exec: Exec = (argv) => {
    calls.push(argv);
    if (argv[3] === "show-ref") return { code: known.includes(argv[argv.length - 1]!) ? 0 : 1, stderr: "" };
    if (argv[3] === "fetch" && failFetch) return { code: 1, stderr: "offline" };
    return { code: 0, stderr: "" };
  };
  return { calls, exec };
}
const add = (calls: string[][]) => calls.find((c) => c[3] === "worktree");

describe("ensureWorktree", () => {
  test("a new branch starts at the fetched default branch", () => {
    const { calls, exec } = fake(["refs/remotes/origin/HEAD"]);
    ensureWorktree(launch, exec, () => false);
    const fetchAt = calls.findIndex((c) => c[3] === "fetch");
    expect(fetchAt).toBeGreaterThanOrEqual(0);
    expect(calls[fetchAt]).toContain("--prune");
    expect(fetchAt).toBeLessThan(calls.findIndex((c) => c[3] === "worktree"));
    expect(add(calls)).toEqual([
      "git",
      "-C",
      "/r",
      "worktree",
      "add",
      "--no-track",
      "/w/x",
      "-b",
      "wboard-1",
      "origin/HEAD",
    ]);
  });
  test("falls back to origin/main when origin/HEAD is unset", () => {
    const { calls, exec } = fake([]);
    ensureWorktree(launch, exec, () => false);
    expect(add(calls)?.at(-1)).toBe("origin/main");
  });
  test("a branch on origin is checked out from there", () => {
    const { calls, exec } = fake(["refs/remotes/origin/wboard-1"]);
    ensureWorktree(launch, exec, () => false);
    expect(add(calls)?.at(-1)).toBe("origin/wboard-1");
  });
  test("a failed fetch refuses the run and makes no worktree", () => {
    const { calls, exec } = fake([], true);
    expect(() => ensureWorktree(launch, exec, () => false)).toThrow("offline");
    expect(add(calls)).toBeUndefined();
  });
  test("an existing worktree is reused with no fetch", () => {
    const { calls, exec } = fake([]);
    ensureWorktree(launch, exec, () => true);
    expect(calls).toEqual([]);
  });
  test("an existing local branch is checked out without a fetch", () => {
    const { calls, exec } = fake(["refs/heads/wboard-1"]);
    ensureWorktree(launch, exec, () => false);
    expect(calls.some((c) => c[3] === "fetch")).toBe(false);
    expect(add(calls)?.at(-1)).toBe("wboard-1");
  });
});
