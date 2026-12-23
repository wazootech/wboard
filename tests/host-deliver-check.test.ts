import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import * as said from "@/core/scm/host-failures.ts";
import { checkCommit } from "@/host/deliver-check.ts";
import { FILE_MAX } from "@/host/deliver-files.ts";
import { deliveryGit } from "@/host/deliver-git.ts";
import { ownWorktree } from "@/host/deliver-worktree.ts";
import { deliveryWorld } from "./fixtures/delivery-world.ts";
import { git } from "./fixtures/reviewer-repo.ts";
import { refused, tracked } from "./fixtures/stage.ts";

// What a commit really holds is checked, whoever made it: here the commits are made by hand.
setDefaultTimeout(120_000);

let world: ReturnType<typeof deliveryWorld>;
beforeEach(() => void (world = deliveryWorld()));
afterEach(() => world.remove());

const entry = (mode: string, sha: string, path: string) => () => {
  // Git itself refuses some of these names on Windows unless told not to.
  git(
    world.place.worktree,
    "-c",
    "core.protectNTFS=false",
    "update-index",
    "--add",
    "--cacheinfo",
    `${mode},${sha},${path}`,
  );
  git(world.place.worktree, "commit", "--quiet", "-m", path);
};
const blob = () => git(world.repoDir, "rev-parse", "HEAD:a.txt");

const cases: [string, () => void, string][] = [
  ["a link", () => entry("120000", blob(), "to")(), said.LINK_IN_WORK],
  ["a repository", () => entry("160000", git(world.repoDir, "rev-parse", "HEAD"), "sub")(), said.UNSUPPORTED_FILE],
  ["a large file", () => tracked(world, { "big.txt": "x".repeat(FILE_MAX + 1) }), said.TOO_LARGE],
  ["a new secret", () => tracked(world, { ".env": "K=1\n" }), said.CREDENTIAL_FILE],
  [
    "a filtered file",
    () => {
      writeFileSync(join(world.repoDir, ".git", "info", "attributes"), "*.enc filter=crypt\n");
      tracked(world, { "s.enc": "x\n" });
    },
    said.UNSUPPORTED_FILE,
  ],
  ["a name Windows cannot hold", () => entry("100644", blob(), "aux.txt")(), said.UNSUPPORTED_FILE],
];

test.each(cases)("a commit that holds %s is refused", async (_, make, told) => {
  const from = git(world.repoDir, "rev-parse", "wboard-7");
  make();
  const made = await deliveryGit(ownWorktree(world.place));
  try {
    const to = git(world.repoDir, "rev-parse", "wboard-7");
    await expect(checkCommit(made, from, to)).rejects.toEqual(refused(told));
  } finally {
    made.remove();
  }
});
