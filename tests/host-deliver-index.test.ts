import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COMMIT_FAILED, UNSUPPORTED_FILE } from "@/core/scm/host-failures.ts";
import { ensureWorktree, execSync } from "@/host/launch.ts";
import { deliveryWorld } from "./fixtures/delivery-world.ts";
import { git } from "./fixtures/reviewer-repo.ts";
import { refused, stage, tracked } from "./fixtures/stage.ts";

// What the worktree's own index says, and line endings, which are git's to decide.
setDefaultTimeout(120_000);

let world: ReturnType<typeof deliveryWorld>;
beforeEach(() => void (world = deliveryWorld()));
afterEach(() => world.remove());

const at = (path: string) => join(world.place.worktree, path);
const wt = (...args: string[]) => git(world.place.worktree, ...args);

/** sparse makes the worktree again, as wboard does, from a main checkout that leaves `big/` out. */
function sparse(): void {
  tracked(world, { "big/one.txt": "1\n", "src/two.txt": "2\n" });
  git(world.repoDir, "worktree", "remove", "--force", world.place.worktree);
  git(world.repoDir, "sparse-checkout", "set", "src");
  ensureWorktree(world.place, execSync);
}

describe("files the worktree is told to leave alone", () => {
  test("a sparse checkout's are not delivered as deleted", async () => {
    sparse();
    expect(wt("ls-files", "-t", "big")).toBe("S big/one.txt");
    world.write("src/two.txt", "3\n");
    expect(await stage(world)).toEqual(["M\tsrc/two.txt"]);
  });

  test("a local edit that was hidden is not published", async () => {
    wt("update-index", "--skip-worktree", "gone.txt");
    world.write("gone.txt", "my own settings\n");
    world.write("a.txt", "two\n");
    expect(await stage(world)).toEqual(["M\ta.txt"]);
  });

  test("new work that would take the place of one is refused", async () => {
    sparse();
    world.write("big", "a file where the folder was\n");
    await expect(stage(world)).rejects.toEqual(refused(COMMIT_FAILED));
  });

  test("nothing is delivered when the worktree's index cannot be read", async () => {
    world.write("a.txt", "two\n");
    const index = join(world.repoDir, ".git", "worktrees", "wboard-7", "index");
    writeFileSync(index, "not an index");
    await expect(stage(world)).rejects.toEqual(refused(COMMIT_FAILED));
    rmSync(index);
    await expect(stage(world)).rejects.toEqual(refused(COMMIT_FAILED));
  });
});

test("a filtered file checked out in the same moment as the index was written is left alone", async () => {
  // The branch holds the file sealed and the worktree holds it open, as with git-crypt or Git LFS.
  for (const which of ["clean", "smudge"]) git(world.repoDir, "config", `filter.crypt.${which}`, "tr a-z n-za-m");
  world.write(".gitattributes", "s.enc filter=crypt\n");
  world.write("s.enc", "plain\n");
  tracked(world, {});
  // Git then cannot trust the file's time, and compares what is in it.
  const { atime, mtime } = statSync(at("s.enc"));
  utimesSync(join(world.repoDir, ".git", "worktrees", "wboard-7", "index"), atime, mtime);
  world.write("new.md", "x\n");
  expect(await stage(world)).toEqual(["A\tnew.md"]);
  world.write("s.enc", "other\n");
  await expect(stage(world)).rejects.toEqual(refused(UNSUPPORTED_FILE));
});

test("a file nobody wrote is not rewritten by a new rule about its line endings", async () => {
  world.write("crlf.txt", "1\r\n2\r\n");
  wt("-c", "core.autocrlf=false", "add", "crlf.txt");
  tracked(world, { ".gitattributes": "*.txt text\n" });
  world.write("new.md", "x\n");
  expect(await stage(world)).toEqual(["A\tnew.md"]);
});

describe("a changed file's line endings are what `git add` makes them", () => {
  const cases = ["true", "false"].flatMap((autocrlf) => ["\r\n", "\n"].map((stored) => ({ autocrlf, stored })));
  test.each(cases)("%o", async ({ autocrlf, stored }) => {
    const lines = (last: string, end: string) => ["1", "2", last, ""].join(end);
    world.write("f.txt", lines("3", stored));
    wt("-c", "core.autocrlf=false", "add", "f.txt");
    wt("commit", "--quiet", "-m", "f");
    git(world.repoDir, "config", "core.autocrlf", autocrlf);
    // As an editor leaves it under each setting.
    world.write("f.txt", lines("X", autocrlf === "true" ? "\r\n" : stored));
    world.write("new.txt", lines("n", "\r\n"));
    const staged = await stage(world, "sha");
    wt("add", "f.txt", "new.txt");
    expect(staged).toEqual([`f.txt ${wt("rev-parse", ":f.txt")}`, `new.txt ${wt("rev-parse", ":new.txt")}`]);
  });
});
