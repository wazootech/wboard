import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { ensureWorktree, type Exec } from "@/host/launch.ts";

const launch = { repoDir: "/r", worktree: "/w/x", branch: "wboard-1" };

function fake(known: string[], failFetch = false) {
  const calls: string[][] = [];
  const exec: Exec = (argv) => {
    calls.push(argv);
    if (argv.includes("show-ref")) return { code: known.includes(argv[argv.length - 1]!) ? 0 : 1, stderr: "" };
    if (argv.includes("fetch") && failFetch) return { code: 1, stderr: "offline" };
    return { code: 0, stderr: "" };
  };
  return { calls, exec };
}
const add = (calls: string[][]) => calls.find((c) => c.includes("worktree"));

describe("ensureWorktree", () => {
  test("a new branch starts at the fetched default branch", () => {
    const { calls, exec } = fake(["refs/remotes/origin/HEAD"]);
    ensureWorktree(launch, exec, () => false);
    const fetchAt = calls.findIndex((c) => c.includes("fetch"));
    expect(fetchAt).toBeGreaterThanOrEqual(0);
    expect(calls[fetchAt]).toContain("--prune");
    expect(fetchAt).toBeLessThan(calls.findIndex((c) => c.includes("worktree")));
    expect(add(calls)).toEqual([
      "git",
      "-C",
      "/r",
      "-c",
      add(calls)![4]!,
      "worktree",
      "add",
      "--no-track",
      "/w/x",
      "-b",
      "wboard-1",
      "origin/HEAD",
    ]);
    expect(add(calls)![4]).toStartWith("core.hooksPath=");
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
    expect(calls.some((c) => c.includes("fetch"))).toBe(false);
    expect(add(calls)?.at(-1)).toBe("wboard-1");
  });
  test("a post-checkout hook on an existing branch does not run", () => {
    const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" });
    const root = mkdtempSync(join(tmpdir(), "wb547-"));
    const repo = join(root, "repo");
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "a@b.c");
    git(repo, "config", "user.name", "t");
    git(repo, "config", "core.hooksPath", ".githooks");
    mkdirSync(join(repo, ".githooks"));
    const marker = join(root, "ran").replaceAll("\\", "/");
    writeFileSync(join(repo, ".githooks", "post-checkout"), `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "x", "--no-verify");
    git(repo, "branch", "wboard-1");
    git(repo, "branch", "control");
    // Control: without the override the hook does run.
    git(repo, "worktree", "add", join(root, "ctl"), "control");
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);
    // A hook planted in the old fixed, guessable folder must not run either.
    const planted = join(tmpdir(), "wboard-no-hooks");
    const hadPlanted = existsSync(planted);
    if (!hadPlanted) {
      mkdirSync(planted);
      writeFileSync(join(planted, "post-checkout"), `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
    }
    const exec: Exec = (argv) => {
      try {
        execFileSync(argv[0]!, argv.slice(1), { encoding: "utf8", stdio: "pipe" });
        return { code: 0, stderr: "" };
      } catch (e) {
        return { code: 1, stderr: String(e) };
      }
    };
    const worktree = join(root, "wt");
    try {
      ensureWorktree({ repoDir: repo, worktree, branch: "wboard-1" }, exec);
      expect(existsSync(join(worktree, ".githooks", "post-checkout"))).toBe(true);
      expect(existsSync(marker)).toBe(false);
    } finally {
      if (!hadPlanted) rmSync(planted, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });
});
