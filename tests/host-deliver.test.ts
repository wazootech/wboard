import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, chmodSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as said from "@/core/scm/host-failures.ts";
import { UNPUSHED_MAX } from "@/host/deliver-check.ts";
import { deliveryWorld, PULLS } from "./fixtures/delivery-world.ts";
import { git } from "./fixtures/reviewer-repo.ts";

// Each test starts real git many times, which is slow on Windows.
setDefaultTimeout(120_000);

let world: ReturnType<typeof deliveryWorld>;
beforeEach(() => void (world = deliveryWorld()));
afterEach(() => world.remove());

/** refusing makes the origin refuse every push, until the function returned is called. */
function refusing(): () => void {
  const hook = join(world.origin, "hooks", "pre-receive");
  writeFileSync(hook, "#!/bin/sh\nexit 1\n");
  chmodSync(hook, 0o755);
  return () => rmSync(hook);
}

const local = () => git(world.place.worktree, "rev-parse", "HEAD");
const refused = (told: string) => expect.objectContaining({ said: told });

describe("delivering a run's work (#399)", () => {
  test("commits what changed, pushes the task's branch and opens one pull request", async () => {
    world.write("a.txt", "two\n");
    world.write("new/b.txt", "new\n");
    world.write("build/out.txt", "ignored\n");
    rmSync(join(world.place.worktree, "gone.txt"));
    expect(await world.run()).toBe(`${PULLS}/9`);
    expect(world.pushed()).toBe(local());
    expect(git(world.origin, "diff", "--name-status", "main", "wboard-7").split("\n")).toEqual([
      "M\ta.txt",
      "D\tgone.txt",
      "A\tnew/b.txt",
    ]);
    expect(git(world.origin, "log", "-1", "--format=%an|%B", "wboard-7")).toBe(
      "ada|Fix the thing\n\nWboard-Agent: codex\nWboard-Run: hr_1",
    );
    expect(git(world.place.worktree, "status", "--porcelain")).toBe("");
    expect(world.opened).toEqual([
      { branch: "wboard-7", title: "Fix the thing", body: expect.stringMatching(/^Closes #7[^]*It works now\.$/) },
    ]);
  });

  test("a fixer pushes to its open pull request and opens none", async () => {
    world.links.push({ id: "3", url: `${PULLS}/3`, open: true, head: "x" });
    world.write("a.txt", "two\n");
    expect(await world.run({ pullRequest: `${PULLS}/3` })).toBe(`${PULLS}/3`);
    expect(world.pushed()).toBe(local());
    expect(world.opened).toEqual([]);
    await expect(world.run({ pullRequest: `${PULLS}/3` })).rejects.toEqual(refused(said.NO_CHANGES));
  });

  test("a fixer whose pull request is not open from the branch delivers nothing", async () => {
    world.write("a.txt", "two\n");
    await expect(world.run({ pullRequest: `${PULLS}/3` })).rejects.toEqual(refused(said.WRONG_PULL));
    world.links.push({ id: "4", url: `${PULLS}/4`, open: true, head: "x" });
    await expect(world.run({ pullRequest: `${PULLS}/3` })).rejects.toEqual(refused(said.WRONG_PULL));
    expect(world.pushed()).toBe("");
  });

  test("no changes fail", async () => {
    await expect(world.run()).rejects.toEqual(refused(said.NO_CHANGES));
    expect(world.pushed()).toBe("");
  });

  test("a failed push keeps the commit, and the next delivery sends it", async () => {
    world.write("a.txt", "two\n");
    const unrefuse = refusing();
    await expect(world.run()).rejects.toEqual(refused(said.PUSH_REJECTED));
    const made = local();
    expect(git(world.place.worktree, "status", "--porcelain")).toBe("");
    unrefuse();
    expect(await world.run()).toBe(`${PULLS}/9`);
    expect(world.pushed()).toBe(made);
  });

  test("a branch that moved on the remote is not forced over", async () => {
    git(world.root, "clone", "--quiet", world.origin, "other");
    const other = join(world.root, "other");
    git(other, "commit", "--quiet", "--allow-empty", "-m", "theirs");
    git(other, "push", "--quiet", "origin", "HEAD:wboard-7");
    const theirs = world.pushed();
    world.write("a.txt", "two\n");
    await expect(world.run()).rejects.toEqual(refused(said.PUSH_REJECTED));
    expect(world.pushed()).toBe(theirs);
  });

  test("a pull request that failed to open is opened next time, once", async () => {
    world.write("a.txt", "two\n");
    world.state.fail = true;
    await expect(world.run()).rejects.toEqual(refused(said.PULL_FAILED));
    expect(world.pushed()).toBe(local());
    world.state.fail = false;
    expect(await world.run()).toBe(`${PULLS}/9`);
    await expect(world.run()).rejects.toEqual(refused(said.NO_CHANGES));
    expect(world.opened).toHaveLength(1);
  });

  test("work whose pull request was closed or merged is not opened again", async () => {
    world.write("a.txt", "two\n");
    await world.run();
    world.links.splice(0, 1, { id: "9", url: `${PULLS}/9`, open: false, head: local() });
    git(world.origin, "update-ref", "-d", "refs/heads/wboard-7");
    await expect(world.run()).rejects.toEqual(refused(said.NO_CHANGES));
    expect(world.pushed()).toBe("");
  });

  test("work whose pull request was merged with a commit of someone else's is not opened again", async () => {
    world.write("a.txt", "two\n");
    await world.run();
    world.links.splice(0, 1, { id: "9", url: `${PULLS}/9`, open: false, head: "another" });
    git(world.origin, "update-ref", "-d", "refs/heads/wboard-7");
    await expect(world.run()).rejects.toEqual(refused(said.NO_CHANGES));
    expect(world.pushed()).toBe("");
    expect(world.opened).toHaveLength(1);
  });

  test("a run that changed nothing does not deliver an earlier run's commit", async () => {
    world.write("a.txt", "two\n");
    const unrefuse = refusing();
    await expect(world.run()).rejects.toEqual(refused(said.PUSH_REJECTED));
    unrefuse();
    await expect(world.run({ run: "hr_2" })).rejects.toEqual(refused(said.NO_CHANGES));
    expect(world.pushed()).toBe("");
  });

  test("an earlier commit that nobody pushed is checked like a new one", async () => {
    world.write(".env", "K=1\n");
    git(world.place.worktree, "add", "-f", ".env");
    git(world.place.worktree, "commit", "--quiet", "-m", "oops");
    git(world.place.worktree, "rm", "--quiet", ".env");
    git(world.place.worktree, "commit", "--quiet", "-m", "gone again");
    world.write("a.txt", "two\n");
    await expect(world.run()).rejects.toEqual(refused(said.CREDENTIAL_FILE));
    expect(world.pushed()).toBe("");
  });

  test("only a task's own branch is delivered", async () => {
    git(world.place.worktree, "checkout", "--quiet", "-b", "elsewhere");
    world.write("a.txt", "two\n");
    await expect(world.run({ place: { ...world.place, branch: "elsewhere" } })).rejects.toEqual(
      refused(said.NOT_OWN_WORKTREE),
    );
    expect(git(world.origin, "for-each-ref", "refs/heads/elsewhere")).toBe("");
  });

  test("a branch that moved while the work was committed is not written over", async () => {
    world.write("a.txt", "two\n");
    let moved = "";
    const stopped = () => {
      if (!moved) {
        git(world.place.worktree, "commit", "--quiet", "--allow-empty", "-m", "theirs");
        moved = local();
      }
      return false;
    };
    await expect(world.run({ stopped })).rejects.toEqual(refused(said.COMMIT_FAILED));
    expect(local()).toBe(moved);
    expect(world.pushed()).toBe("");
  });

  test("a person who signs their pushes does not stop one", async () => {
    appendFileSync(world.settings, "[push]\n\tgpgSign = true\n");
    world.write("a.txt", "two\n");
    expect(await world.run()).toBe(`${PULLS}/9`);
  });

  test("after the pull request failed to open, a new run that changes nothing opens it", async () => {
    world.write("a.txt", "two\n");
    world.state.fail = true;
    await expect(world.run()).rejects.toEqual(refused(said.PULL_FAILED));
    world.state.fail = false;
    expect(await world.run({ run: "hr_2" })).toBe(`${PULLS}/9`);
    expect(world.opened).toHaveLength(1);
  });

  test("a new run that changes nothing opens nothing after a merged or closed one, or for another's commit", async () => {
    world.write("a.txt", "two\n");
    await world.run();
    world.links.splice(0, 1, { id: "9", url: `${PULLS}/9`, open: false, head: local() });
    await expect(world.run({ run: "hr_2" })).rejects.toEqual(refused(said.NO_CHANGES));
    world.links.length = 0;
    git(world.place.worktree, "commit", "--quiet", "--allow-empty", "-m", "theirs");
    git(world.place.worktree, "push", "--quiet", "origin", "HEAD:wboard-7");
    await expect(world.run({ run: "hr_3" })).rejects.toEqual(refused(said.NO_CHANGES));
    expect(world.opened).toHaveLength(1);
  });

  test("a push setting of the person's cannot leave the branch unsent", async () => {
    appendFileSync(world.settings, "[push]\n\trecurseSubmodules = only\n");
    world.write("a.txt", "two\n");
    expect(await world.run()).toBe(`${PULLS}/9`);
    expect(world.pushed()).toBe(local());
  });

  test("a branch that is not at the commit after the push is not said to be delivered", async () => {
    const hook = join(world.origin, "hooks", "post-receive");
    writeFileSync(hook, "#!/bin/sh\ngit update-ref refs/heads/wboard-7 refs/heads/main\n");
    chmodSync(hook, 0o755);
    world.write("a.txt", "two\n");
    await expect(world.run()).rejects.toEqual(refused(said.PUSH_REJECTED));
    expect(world.opened).toEqual([]);
  });

  test("a commit that only another remote holds is checked like a new one", async () => {
    const other = join(world.root, "private.git");
    git(world.root, "init", "--quiet", "--bare", other);
    git(world.repoDir, "remote", "add", "private", other);
    world.write(".env", "K=1\n");
    git(world.place.worktree, "add", "-f", ".env");
    git(world.place.worktree, "commit", "--quiet", "-m", "secret");
    git(world.place.worktree, "push", "--quiet", "private", "HEAD:wboard-7");
    world.write("a.txt", "two\n");
    await expect(world.run()).rejects.toEqual(refused(said.CREDENTIAL_FILE));
    expect(world.pushed()).toBe("");
  });

  test.each([
    ["main's own files", undefined],
    ["one of main's files that the merge changed", ".npmrc"],
    ["a secret added in the merge itself", ".env"],
  ])("after a merge of main, %s", async (_, written) => {
    const seed = join(world.root, "seed");
    writeFileSync(join(seed, ".npmrc"), "registry=x\n");
    git(seed, "add", "-f", ".npmrc");
    git(seed, "commit", "--quiet", "-m", "main work");
    git(seed, "push", "--quiet", world.origin, "main");
    git(world.repoDir, "fetch", "--quiet", "origin");
    world.write("mine.txt", "1\n");
    git(world.place.worktree, "add", "mine.txt");
    git(world.place.worktree, "commit", "--quiet", "-m", "mine");
    git(world.place.worktree, "merge", "--quiet", "--no-commit", "origin/main");
    if (written) world.write(written, "K=1\n");
    if (written) git(world.place.worktree, "add", "-f", written);
    git(world.place.worktree, "commit", "--quiet", "-m", "merge");
    world.write("a.txt", "two\n");
    if (written === ".env") await expect(world.run()).rejects.toEqual(refused(said.CREDENTIAL_FILE));
    else expect(await world.run()).toBe(`${PULLS}/9`);
  });

  test("a second delivery in a worktree with a filtered file it never wrote goes through", async () => {
    // The branch holds the file sealed and the worktree holds it open, as with git-crypt.
    for (const which of ["clean", "smudge"]) git(world.repoDir, "config", `filter.crypt.${which}`, "tr a-z n-za-m");
    world.write(".gitattributes", "s.enc filter=crypt\n");
    world.write("s.enc", "plain\n");
    utimesSync(join(world.place.worktree, "s.enc"), new Date(0), new Date(0));
    git(world.place.worktree, "add", "-A");
    git(world.place.worktree, "commit", "--quiet", "-m", "sealed");
    git(world.place.worktree, "push", "--quiet", "origin", "HEAD:wboard-7");
    world.write("a.txt", "two\n");
    await world.run();
    world.write("a.txt", "three\n");
    await world.run({ run: "hr_2" });
    expect(git(world.origin, "show", "wboard-7:a.txt")).toBe("three");
  });

  test("an index that cannot be moved after the commit is logged, and the work is still pushed", async () => {
    world.write("a.txt", "two\n");
    const lock = join(world.repoDir, ".git", "worktrees", "wboard-7", "index.lock");
    writeFileSync(lock, "");
    const lines: string[] = [];
    expect(await world.run({ log: (line) => void lines.push(line) })).toBe(`${PULLS}/9`);
    expect(world.pushed()).toBe(git(world.repoDir, "rev-parse", "wboard-7"));
    expect(lines.join()).toContain("index.lock");
  });

  test("commits fetched from another repository than the one pushed to do not count as pushed", async () => {
    const other = join(world.root, "private.git");
    git(world.root, "clone", "--quiet", "--bare", world.origin, other);
    git(world.repoDir, "remote", "set-url", "--push", "origin", world.origin);
    git(world.repoDir, "remote", "set-url", "origin", other);
    world.write(".env", "K=1\n");
    git(world.place.worktree, "add", "-f", ".env");
    git(world.place.worktree, "commit", "--quiet", "-m", "secret");
    git(world.place.worktree, "push", "--quiet", other, "HEAD:wboard-7");
    git(world.repoDir, "fetch", "--quiet", "origin");
    world.write("a.txt", "two\n");
    await expect(world.run()).rejects.toEqual(refused(said.CREDENTIAL_FILE));
    expect(world.pushed()).toBe("");
  });

  test("what the target's default branch holds is not checked again, whatever origin was fetched from", async () => {
    const seed = join(world.root, "seed");
    writeFileSync(join(seed, ".env"), "K=1\n");
    git(seed, "add", "-f", ".env");
    git(seed, "commit", "--quiet", "-m", "long ago");
    git(seed, "push", "--quiet", world.origin, "main");
    git(world.repoDir, "fetch", "--quiet", "origin");
    git(world.place.worktree, "merge", "--quiet", "--ff-only", "origin/main");
    git(world.repoDir, "remote", "set-url", "--push", "origin", world.origin);
    git(world.repoDir, "remote", "set-url", "origin", join(world.root, "private.git"));
    world.write("a.txt", "two\n");
    expect(await world.run()).toBe(`${PULLS}/9`);
  });

  test("more unpushed commits than can be checked are refused", async () => {
    let parent = local();
    const tree = `${parent}^{tree}`;
    for (let i = 0; i <= UNPUSHED_MAX; i++) parent = git(world.repoDir, "commit-tree", tree, "-p", parent, "-m", "x");
    git(world.repoDir, "update-ref", "refs/heads/wboard-7", parent);
    await expect(world.run()).rejects.toEqual(refused(said.TOO_MANY_COMMITS));
    expect(world.pushed()).toBe("");
  });

  test("another repository's origin is never pushed to", async () => {
    world.write("a.txt", "two\n");
    world.state.remote = false;
    await expect(world.run()).rejects.toEqual(refused(said.NOT_OUR_REMOTE));
    expect(world.pushed()).toBe("");
  });

  test.each([1, 2, 3])("a stop before step %d leaves what follows undone", async (step) => {
    world.write("a.txt", "two\n");
    let asked = 0;
    await expect(world.run({ stopped: () => ++asked >= step })).rejects.toEqual(refused("stopped"));
    expect(world.pushed() === "").toBe(step < 3);
    expect(world.opened).toEqual([]);
  });
});

test("a remote that cannot be read leaves the work uncommitted in the worktree", async () => {
  world.write("a.txt", "two\n");
  git(world.repoDir, "config", "remote.origin.pushurl", join(world.root, "nowhere"));
  await expect(world.run()).rejects.toEqual(refused(said.PUSH_REJECTED));
  expect(git(world.place.worktree, "status", "--porcelain")).toBe("M a.txt");
});
