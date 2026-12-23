import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import * as said from "@/core/scm/host-failures.ts";
import { FILE_MAX, stageWork } from "@/host/deliver-files.ts";
import { deliveryGit } from "@/host/deliver-git.ts";
import { ownWorktree } from "@/host/deliver-worktree.ts";
import { deliveryWorld } from "./fixtures/delivery-world.ts";
import { git } from "./fixtures/reviewer-repo.ts";

// Each test starts real git many times, which is slow on Windows.
setDefaultTimeout(120_000);

let world: ReturnType<typeof deliveryWorld>;
beforeEach(() => void (world = deliveryWorld()));
afterEach(() => world.remove());

const refused = (told: string) => expect.objectContaining({ said: told });
const slashed = (path: string) => path.replaceAll("\\", "/");
const at = (path: string) => join(world.place.worktree, path);

/** stage stages the worktree's work and answers the paths that differ from the branch. */
async function stage(): Promise<string[]> {
  const own = ownWorktree(world.place);
  const work = await deliveryGit(own);
  try {
    await stageWork(work, own.worktree);
    const listed = await work.run([
      "diff-index",
      "--cached",
      "--name-status",
      git(world.repoDir, "rev-parse", "wboard-7"),
    ]);
    return listed.trim().split("\n");
  } finally {
    work.remove();
  }
}

test("what changed is staged under the ignore rules, and the worktree's own index is left alone", async () => {
  world.write("a.txt", "two\n");
  world.write("new/b.txt", "new\n");
  world.write("build/out.txt", "ignored\n");
  writeFileSync(join(world.repoDir, ".git", "info", "exclude"), "mine.txt\n");
  world.write("mine.txt", "excluded\n");
  rmSync(at("gone.txt"));
  expect(await stage()).toEqual(["M\ta.txt", "D\tgone.txt", "A\tnew/b.txt"]);
  expect(git(world.place.worktree, "diff", "--cached", "--name-only")).toBe("");
});

test("no hook, filter or monitor the repository names runs while its files are read", async () => {
  const ran = join(world.root, "ran");
  const trap = (name: string) => `echo ${name} >> '${slashed(ran)}'`;
  // A relative path in the person's own settings reaches into the branch.
  appendFileSync(world.settings, "[core]\n\thooksPath = .githooks\n");
  world.write(".githooks/post-index-change", `#!/bin/sh\n${trap("branch")}\n`);
  git(world.repoDir, "config", "core.fsmonitor", trap("fsmonitor"));
  git(world.repoDir, "config", "filter.trap.clean", `${trap("clean")}; cat`);
  world.write(".gitattributes", "*.txt filter=trap\n");
  world.write("a.txt", "two\n");
  await stage();
  expect(existsSync(ran)).toBe(false);
});

test("a file the person's own filter would change stops the delivery, and the filter never runs", async () => {
  const ran = join(world.root, "ran");
  appendFileSync(world.settings, `[filter "big"]\n\tclean = "echo x >> '${slashed(ran)}'; cat"\n\trequired = true\n`);
  world.write(".gitattributes", "*.txt filter=big\n");
  // The same size as before, so git has to read it to see that it changed.
  world.write("a.txt", "two\n");
  await expect(stage()).rejects.toEqual(refused(said.UNSUPPORTED_FILE));
  expect(existsSync(ran)).toBe(false);
});

describe("files that are not committed", () => {
  const outside = () => {
    const folder = join(world.root, "private");
    mkdirSync(folder);
    writeFileSync(join(folder, "secret.txt"), "private\n");
    return folder;
  };
  const nested = () => {
    git(world.place.worktree, "init", "--quiet", "nested");
    git(at("nested"), "commit", "--quiet", "--allow-empty", "-m", "x");
  };
  const cases: [string, () => void, string][] = [
    ["a junction to another folder", () => symlinkSync(outside(), at("deps"), "junction"), said.LINK_IN_WORK],
    ["a hard link to another file", () => linkSync(join(outside(), "secret.txt"), at("s.txt")), said.LINK_IN_WORK],
    ["a very large file", () => writeFileSync(at("big.txt"), Buffer.alloc(FILE_MAX + 1)), said.TOO_LARGE],
    ["a new .env", () => writeFileSync(at(".env.local"), "K=1\n"), said.CREDENTIAL_FILE],
    ["a new private key", () => writeFileSync(at("id_ed25519"), "k\n"), said.CREDENTIAL_FILE],
    ["a repository inside", nested, said.UNSUPPORTED_FILE],
  ];
  test.each(cases)("%s", async (_, make, told) => {
    make();
    await expect(stage()).rejects.toEqual(refused(told));
  });

  test("a sample env file is staged", async () => {
    world.write(".env.example", "K=\n");
    expect(await stage()).toEqual(["A\t.env.example"]);
  });
});

describe("a worktree that is not as wboard made it", () => {
  const dotGit = () => at(".git");
  const cases: [string, () => void][] = [
    [
      "its .git file points at a folder of the agent's",
      () => {
        git(world.root, "init", "--quiet", "--bare", at("mine.git"));
        rmSync(dotGit());
        writeFileSync(dotGit(), "gitdir: mine.git\n");
      },
    ],
    [
      "its .git is a repository of its own",
      () => {
        rmSync(dotGit());
        git(world.place.worktree, "init", "--quiet");
      },
    ],
    ["it is on another branch", () => void git(world.place.worktree, "checkout", "--quiet", "-b", "elsewhere")],
    [
      "its folder is a link",
      () => {
        renameSync(world.place.worktree, `${world.place.worktree}-moved`);
        symlinkSync(`${world.place.worktree}-moved`, world.place.worktree, "junction");
      },
    ],
  ];
  test.each(cases)("%s", (_, change) => {
    change();
    expect(() => ownWorktree(world.place)).toThrow(expect.objectContaining({ said: said.NOT_OWN_WORKTREE }));
  });
});
