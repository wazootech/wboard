import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withoutCredentials } from "@/host/no-credentials.ts";
import { git, reviewerRepo } from "./fixtures/reviewer-repo.ts";

// Each test starts real git many times, which is slow on Windows.
setDefaultTimeout(120_000);

let repo: ReturnType<typeof reviewerRepo>;
beforeEach(() => void (repo = reviewerRepo()));
afterEach(() => repo.remove());

describe("a reviewer that changes its clone has its review discarded (#396)", () => {
  const changes: [string, string, string][] = [
    ["edits a file", `fs.writeFileSync("a.txt", "three\\n");`, "1 file(s), such as a.txt"],
    ["deletes a file", `fs.rmSync("a.txt");`, "such as a.txt"],
    ["adds a file", `fs.writeFileSync("new.txt", "x");`, "such as new.txt"],
    ["commits", `fs.writeFileSync("a.txt", "3"); git("commit", "-am", "x");`, "its commit or branches"],
    ["commits nothing new", `git("commit", "--allow-empty", "-m", "x");`, "its commit or branches"],
    ["makes a branch", `git("branch", "mine");`, "its commit or branches"],
    ["only stages a removal", `git("rm", "--cached", "-q", "a.txt");`, "its staged files"],
    ["changes a setting", `git("config", "core.fsmonitor", "echo");`, "its git settings or hooks"],
    [
      "hides a new file behind a new ignore file",
      `fs.mkdirSync("d"); fs.writeFileSync("d/.gitignore", "*"); fs.writeFileSync("d/x", "1");`,
      "d/.gitignore",
    ],
  ];
  test.each(changes)("%s", async (_name, script, said) => {
    const status = await repo.review(script);
    expect(status.state).toBe("ended");
    expect(status.reason).toStartWith("review refused: the reviewer");
    expect(status.reason).toContain(said);
    expect(status.review).toBeUndefined();
    expect(existsSync(repo.clone)).toBe(false);
  });

  test("a reviewer that only reads, and builds into ignored folders, keeps its verdict", async () => {
    const status = await repo.review(`
      git("status"); git("log", "-1"); git("diff", "origin/main...HEAD");
      fs.mkdirSync("build"); fs.writeFileSync("build/out.js", "x"); fs.writeFileSync("build/.gitignore", "*");
      if (fs.readFileSync("a.txt", "utf8").trim() !== "two") process.exit(3);`);
    expect(status).toMatchObject({ reason: "end_turn", review: { verdict: "merge" } });
    expect(existsSync(repo.clone)).toBe(false);
  });
});

test("a hook or a setting a reviewer adds never reaches the main checkout", async () => {
  const before = readFileSync(join(repo.repoDir, ".git", "config"), "utf8");
  const status = await repo.review(`
    const hooks = git("rev-parse", "--git-path", "hooks").toString().trim();
    fs.mkdirSync(hooks, { recursive: true });
    fs.writeFileSync(hooks + "/post-checkout", "#!/bin/sh\\necho ran > planted\\n", { mode: 0o755 });
    git("config", "core.hooksPath", "elsewhere");`);
  expect(status.reason).toContain("its git settings or hooks");
  expect(existsSync(join(repo.repoDir, ".git", "hooks", "post-checkout"))).toBe(false);
  expect(readFileSync(join(repo.repoDir, ".git", "config"), "utf8")).toBe(before);
  git(repo.repoDir, "checkout", "--quiet", "--detach");
  expect(existsSync(join(repo.repoDir, "planted"))).toBe(false);
});

test("a reviewer's git cannot reach an SSH remote, whatever ssh program is set", async () => {
  const marker = join(repo.root, "ssh-ran").replaceAll("\\", "/");
  const status = await repo.review(`
    const env = { ...process.env, GIT_SSH: "not-used" };
    const ssh = 'echo > "${marker}";';
    const ran = spawnSync("git", ["-c", "core.sshCommand=" + ssh, "ls-remote", "git@example.invalid:a/b"], { env });
    if (ran.status === 0 || !String(ran.stderr).includes("no git over SSH")) process.exit(3);`);
  expect(status.review?.verdict).toBe("merge");
  expect(existsSync(marker)).toBe(false);
});

test("a link a reviewer left is removed, never followed", async () => {
  const outside = join(repo.root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "keep"), "x");
  await repo.review(`fs.symlinkSync(${JSON.stringify(outside)}, "link", "junction");`);
  expect(existsSync(repo.clone)).toBe(false);
  expect(existsSync(join(outside, "keep"))).toBe(true);
});

test("a clone left by a run that was stopped halfway is made again", async () => {
  mkdirSync(join(repo.clone, ".git"), { recursive: true });
  writeFileSync(join(repo.clone, ".git", "wboard-review-clone"), "");
  writeFileSync(join(repo.clone, "half"), "x");
  expect((await repo.review("")).review?.verdict).toBe("merge");
});

test("a folder wboard did not make, and an old review worktree, are left alone", async () => {
  const old = `${repo.worktree}-review`;
  git(repo.repoDir, "worktree", "add", "--quiet", "--detach", old);
  writeFileSync(join(old, "mine"), "x");
  expect((await repo.review("")).review?.verdict).toBe("merge");
  expect(existsSync(join(old, "mine"))).toBe(true);
  expect(repo.logs.join("\n")).toContain("old review worktree");
  mkdirSync(repo.clone, { recursive: true });
  writeFileSync(join(repo.clone, "mine"), "x");
  const status = await repo.review("");
  expect(status).toMatchObject({ failed: true, reason: expect.stringContaining("is not a review clone") });
  expect(existsSync(join(repo.clone, "mine"))).toBe(true);
});

test("what a reviewer writes to its global git config is gone before the next review", () => {
  const file = withoutCredentials(repo.repoDir).GIT_CONFIG_GLOBAL as string;
  writeFileSync(file, "[core]\n\thooksPath = planted\n");
  withoutCredentials(repo.repoDir);
  expect(readFileSync(file, "utf8")).toBe("");
});
