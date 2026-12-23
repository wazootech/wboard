import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reviewClone } from "@/host/review-clone.ts";
import { git, reviewerRepo } from "./fixtures/reviewer-repo.ts";

// Each test starts real git many times, which is slow on Windows.
setDefaultTimeout(120_000);

let repo: ReturnType<typeof reviewerRepo>;
const env = { ...process.env };
beforeEach(() => void (repo = reviewerRepo()));
afterEach(() => {
  for (const name of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_TEMPLATE_DIR"])
    if (env[name] === undefined) delete process.env[name];
    else process.env[name] = env[name];
  repo.remove();
});

/** ownConfig gives the host's git only `text` as its config, whatever this computer has. */
function ownConfig(text: string): void {
  const file = join(repo.root, "gitconfig");
  writeFileSync(file, text);
  process.env.GIT_CONFIG_GLOBAL = file;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
}

/** leftover plants a folder, marked or not, and a record of it under a process ID. */
function leftover(cwd: string, pid: string, marked = true): string {
  const name = cwd.split(/[\\/]/).at(-1) as string;
  mkdirSync(join(cwd, ".git"), { recursive: true });
  if (marked) writeFileSync(join(cwd, ".git", "wboard-review-clone"), "");
  mkdirSync(join(repo.repoDir, ".git", "wboard", "reviews"), { recursive: true });
  writeFileSync(join(repo.repoDir, ".git", "wboard", "reviews", name), pid);
  return cwd;
}
/** gone is the process ID of a program that has ended. */
const gone = () => String(spawnSync(process.execPath, ["--version"]).pid);

/**
 * hold keeps `folder` from being emptied until the returned function is called: on Windows with a process working in
 * it, as one a reviewer left behind would, and elsewhere, where that blocks nothing, by taking away its write access.
 */
async function hold(folder: string): Promise<() => Promise<void>> {
  if (process.platform !== "win32") {
    chmodSync(folder, 0o555);
    return async () => chmodSync(folder, 0o755);
  }
  const script = 'console.log("up"); setTimeout(() => {}, 60_000)';
  const child = spawn(process.execPath, ["-e", script], { cwd: folder, stdio: ["ignore", "pipe", "ignore"] });
  // Only once it runs is the folder sure to be held.
  await new Promise((up) => child.stdout.once("data", up));
  const exited = new Promise<void>((done) => child.once("exit", () => done()));
  return () => (child.kill(), exited);
}

const record = (id: string) => join(repo.repoDir, ".git", "wboard", "reviews", `wboard-7-review-${id}`);

describe("a reviewer that changes its clone has its review discarded (#396)", () => {
  const changes: [string, string, string][] = [
    ["edits a file", `fs.writeFileSync("a.txt", "three\\n");`, "1 tracked file(s), such as a.txt"],
    ["deletes a file", `fs.rmSync("a.txt");`, "such as a.txt"],
    ["commits", `fs.writeFileSync("a.txt", "3"); git("commit", "-am", "x");`, "its commit or branches"],
    ["commits nothing new", `git("commit", "--allow-empty", "-m", "x");`, "its commit or branches"],
    ["makes a branch", `git("branch", "mine");`, "its commit or branches"],
    ["removes a remote branch", `git("update-ref", "-d", "refs/remotes/origin/main");`, "its commit or branches"],
    ["only stages a removal", `git("rm", "--cached", "-q", "a.txt");`, "its staged files"],
    ["changes a setting", `git("config", "core.fsmonitor", "echo");`, "its git settings or hooks"],
    [
      "only adds a hook",
      `fs.mkdirSync(".git/hooks", { recursive: true }); fs.writeFileSync(".git/hooks/pre-commit", "x");`,
      "its git settings or hooks",
    ],
    [
      "adds an attributes rule",
      `fs.mkdirSync(".git/info", { recursive: true }); fs.writeFileSync(".git/info/attributes", "* -text");`,
      "its git settings or hooks",
    ],
  ];
  test.each(changes)("%s", async (_name, script, said) => {
    const status = await repo.review(script);
    expect(status.state).toBe("ended");
    expect(status.reason).toStartWith("review refused: the reviewer");
    expect(status.reason).toContain(said);
    expect(status.review).toBeUndefined();
    expect(existsSync(repo.cloneOf("hr_1"))).toBe(false);
  });

  test("a reviewer that only reads keeps its verdict", async () => {
    const status = await repo.review(`
      git("status"); git("log", "-1"); git("diff", "origin/main...HEAD");
      if (fs.readFileSync("a.txt", "utf8").trim() !== "two") process.exit(3);`);
    expect(status).toMatchObject({ reason: "end_turn", review: { verdict: "merge" } });
    expect(existsSync(repo.cloneOf("hr_1"))).toBe(false);
  });
});

test("new files, such as a lockfile or a scratch test, are logged and keep the verdict", async () => {
  const status = await repo.review(`fs.writeFileSync("bun.lock", "x"); fs.writeFileSync("scratch.test.ts", "x");`);
  expect(status.review?.verdict).toBe("merge");
  expect(repo.logs.join("\n")).toMatch(/left 2 new file\(s\), such as .*bun\.lock/);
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

test("a link a reviewer left is removed, never followed", async () => {
  const outside = join(repo.root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "keep"), "x");
  const target = JSON.stringify(outside);
  await repo.review(`
    fs.mkdirSync("node_modules");
    for (const link of ["link", "node_modules/link"]) fs.symlinkSync(${target}, link, "junction");`);
  expect(existsSync(repo.cloneOf("hr_1"))).toBe(false);
  expect(existsSync(join(outside, "keep"))).toBe(true);
});

test("a reviewer that deletes its .git loses its review, and the next one runs", async () => {
  const status = await repo.review(`fs.rmSync(".git", { recursive: true, force: true });`);
  expect(status.reason).toStartWith("review refused:");
  expect(existsSync(repo.cloneOf("hr_1"))).toBe(false);
  expect((await repo.review("", "hr_2")).review?.verdict).toBe("merge");
});

test("a second clone leaves one in use alone, and removes what an ended run left", async () => {
  git(repo.repoDir, "fetch", "--quiet", "origin", "pull/2/head");
  const running = reviewClone(repo.repoDir, repo.cloneOf("hr_a"), repo.head, () => {});
  leftover(repo.cloneOf("hr_old"), gone());
  expect((await repo.review("", "hr_b")).review?.verdict).toBe("merge");
  expect(existsSync(repo.cloneOf("hr_a"))).toBe(true);
  expect(existsSync(repo.cloneOf("hr_old"))).toBe(false);
  expect(existsSync(record("hr_old"))).toBe(false);
  running.remove();
});

test("cleanup leaves another host's clone, and anything it cannot tell is an ended review's", async () => {
  const kept = [
    leftover(repo.cloneOf("hr_other"), String(process.ppid)),
    leftover(repo.cloneOf("hr_nobody"), ""),
    leftover(repo.cloneOf("hr_garbled"), "x"),
    leftover(repo.worktree, gone()),
    leftover(repo.cloneOf("hr_unmarked"), gone(), false),
  ];
  expect((await repo.review("")).review?.verdict).toBe("merge");
  expect(kept.filter((cwd) => !existsSync(cwd))).toEqual([]);
});

test("a relative hooks path never runs the pull request's own hook on the host", async () => {
  repo.remove();
  const marker = join(tmpdir(), `wboard-hook-ran-${process.pid}`).replaceAll("\\", "/");
  repo = reviewerRepo({ hook: `#!/bin/sh\necho ran > "${marker}"\n` });
  ownConfig("[core]\n\thooksPath = .githooks\n");
  expect((await repo.review("")).review?.verdict).toBe("merge");
  const ran = existsSync(marker);
  rmSync(marker, { force: true });
  expect(ran).toBe(false);
});

test("a partly removed clone keeps its marker, and a later review removes it", async () => {
  git(repo.repoDir, "fetch", "--quiet", "origin", "pull/2/head");
  const cwd = repo.cloneOf("hr_a");
  const clone = reviewClone(repo.repoDir, cwd, repo.head, () => {});
  const held = join(cwd, "node_modules", "held");
  mkdirSync(held, { recursive: true });
  writeFileSync(join(held, "file"), "x");
  const release = await hold(held);
  try {
    expect(() => clone.remove()).toThrow();
    expect(existsSync(join(cwd, ".git", "wboard-review-clone"))).toBe(true);
  } finally {
    await release();
  }
  await repo.review("", "hr_b");
  expect(existsSync(cwd)).toBe(false);
});

test("the marker goes after the rest of .git", async () => {
  git(repo.repoDir, "fetch", "--quiet", "origin", "pull/2/head");
  const cwd = repo.cloneOf("hr_a");
  const clone = reviewClone(repo.repoDir, cwd, repo.head, () => {});
  // Sorted after the marker, so a removal in name order would take the marker first.
  const held = join(cwd, ".git", "zz-held");
  mkdirSync(held);
  writeFileSync(join(held, "file"), "x");
  const release = await hold(held);
  try {
    expect(() => clone.remove()).toThrow();
    expect(existsSync(join(cwd, ".git", "wboard-review-clone"))).toBe(true);
  } finally {
    await release();
  }
});

test("a clone swapped for a link to the person's checkout is left alone, and so is the checkout", async () => {
  git(repo.repoDir, "fetch", "--quiet", "origin", "pull/2/head");
  const cwd = repo.cloneOf("hr_a");
  const clone = reviewClone(repo.repoDir, cwd, repo.head, () => {});
  rmSync(cwd, { recursive: true });
  symlinkSync(repo.repoDir, cwd, "junction");
  const files = () => readdirSync(repo.repoDir, { recursive: true }).length;
  const before = files();
  expect(() => clone.remove()).toThrow("left alone");
  expect(files()).toBe(before);
  // A later review's cleanup meets the same link, and only adds its own record and objects.
  expect((await repo.review("", "hr_b")).review?.verdict).toBe("merge");
  expect(repo.logs.join("\n")).toContain("left alone");
  expect(existsSync(join(repo.repoDir, "a.txt"))).toBe(true);
  git(repo.repoDir, "fsck");
  git(repo.repoDir, "status");
});

test("a clone reached through a linked parent folder is left alone", () => {
  git(repo.repoDir, "fetch", "--quiet", "origin", "pull/2/head");
  const cwd = repo.cloneOf("hr_a");
  const clone = reviewClone(repo.repoDir, cwd, repo.head, () => {});
  const moved = join(repo.root, "moved");
  renameSync(join(repo.worktree, ".."), moved);
  symlinkSync(moved, join(repo.worktree, ".."), "junction");
  expect(() => clone.remove()).toThrow("left alone");
  expect(existsSync(join(cwd, "a.txt"))).toBe(true);
});

test("an emptied folder that could not be removed is removed later", async () => {
  const cwd = leftover(repo.cloneOf("hr_old"), gone());
  rmSync(join(cwd, ".git"), { recursive: true });
  await repo.review("");
  expect(existsSync(cwd)).toBe(false);
});

test("a .git that a reviewer turned into a link is removed, never followed", async () => {
  const outside = join(repo.root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "keep"), "x");
  await repo.review(`
    fs.rmSync(".git", { recursive: true, force: true });
    fs.symlinkSync(${JSON.stringify(outside)}, ".git", "junction");`);
  expect(existsSync(repo.cloneOf("hr_1"))).toBe(false);
  expect(existsSync(join(outside, "keep"))).toBe(true);
});

test("a cleanup that fails never fails a review", async () => {
  // A record that is a folder cannot be removed as a file.
  mkdirSync(record("hr_old"), { recursive: true });
  const status = await repo.review(`
    const own = ${JSON.stringify(record("hr_1"))};
    fs.rmSync(own); fs.mkdirSync(own);`);
  expect(status.review?.verdict).toBe("merge");
  expect(repo.logs.join("\n")).toContain("could not remove the reviewer's clone");
});

test("a folder this host did not make, and an old review worktree, are left alone", async () => {
  const old = `${repo.worktree}-review`;
  git(repo.repoDir, "worktree", "add", "--quiet", "--detach", old);
  writeFileSync(join(old, "mine"), "x");
  expect((await repo.review("")).review?.verdict).toBe("merge");
  expect(existsSync(join(old, "mine"))).toBe(true);
  expect(repo.logs.join("\n")).toContain("old review worktree");
  mkdirSync(repo.cloneOf("hr_2"), { recursive: true });
  writeFileSync(join(repo.cloneOf("hr_2"), "mine"), "x");
  const status = await repo.review("", "hr_2");
  expect(status).toMatchObject({ failed: true, reason: expect.stringContaining("left alone") });
  expect(existsSync(join(repo.cloneOf("hr_2"), "mine"))).toBe(true);
});

test("a run ID that would leave the folder is refused", async () => {
  expect((await repo.review("", "x/../../y")).reason).toStartWith("not a run ID");
});

test("hooks from the person's git template are not put in a clone", async () => {
  const template = join(repo.root, "template");
  mkdirSync(join(template, "hooks"), { recursive: true });
  writeFileSync(join(template, "hooks", "pre-commit"), "#!/bin/sh\n");
  process.env.GIT_TEMPLATE_DIR = template;
  const status = await repo.review(`if (fs.existsSync(".git/hooks/pre-commit")) process.exit(3);`);
  expect(status.review?.verdict).toBe("merge");
});

test("a repository with LFS is checked out without its remote", async () => {
  const attributes = join(repo.root, "attributes").replaceAll("\\", "/");
  writeFileSync(attributes, "a.txt filter=lfs\n");
  ownConfig(`[core]\n\tattributesFile = ${attributes}\n[filter "lfs"]\n\tsmudge = false\n\trequired = true\n`);
  expect((await repo.review("")).review?.verdict).toBe("merge");
});

test("a shallow checkout gives a shallow clone whose history reads", async () => {
  repo.remove();
  repo = reviewerRepo({ shallow: true });
  expect((await repo.review(`git("log", "--oneline");`)).review?.verdict).toBe("merge");
});

test.if(process.platform === "win32")("a path past 260 characters is checked out and removed", async () => {
  repo.remove();
  repo = reviewerRepo({ longPath: true });
  ownConfig("");
  expect((await repo.review(`git("status");`)).review?.verdict).toBe("merge");
  expect(existsSync(repo.cloneOf("hr_1"))).toBe(false);
});
