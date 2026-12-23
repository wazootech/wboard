import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as said from "@/core/scm/host-failures.ts";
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
