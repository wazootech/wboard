import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import * as said from "@/core/scm/host-failures.ts";
import { checkName, FILE_MAX, FILES_MAX, isSecret } from "@/host/deliver-files.ts";
import { deliveryGit } from "@/host/deliver-git.ts";
import { stageWork } from "@/host/deliver-stage.ts";
import { ownWorktree } from "@/host/deliver-worktree.ts";
import { deliveryWorld } from "./fixtures/delivery-world.ts";
import { git } from "./fixtures/reviewer-repo.ts";
import { refused, stage, tracked } from "./fixtures/stage.ts";

// Each test starts real git many times, which is slow on Windows.
setDefaultTimeout(120_000);

let world: ReturnType<typeof deliveryWorld>;
beforeEach(() => void (world = deliveryWorld()));
afterEach(() => world.remove());

const at = (path: string) => join(world.place.worktree, path);
const slashed = (path: string) => path.replaceAll("\\", "/");

test("what changed is staged under the ignore rules, and the worktree's own index is left alone", async () => {
  world.write("a.txt", "two\n");
  world.write("new/b.txt", "new\n");
  world.write("build/out.txt", "ignored\n");
  rmSync(at("gone.txt"));
  expect(await stage(world)).toEqual(["M\ta.txt", "D\tgone.txt", "A\tnew/b.txt"]);
  expect(git(world.place.worktree, "diff", "--cached", "--name-only")).toBe("");
});

test("a file can give way to a folder, and a folder to a file", async () => {
  tracked(world, { "dir/in.txt": "x\n" });
  rmSync(at("a.txt"));
  world.write("a.txt/in.txt", "y\n");
  rmSync(at("dir"), { recursive: true });
  world.write("dir", "z\n");
  expect(await stage(world)).toEqual(["D\ta.txt", "A\ta.txt/in.txt", "A\tdir", "D\tdir/in.txt"]);
});

test("no hook, filter or monitor the repository names runs while its files are read", async () => {
  const ran = join(world.root, "ran");
  const trap = (name: string) => `echo ${name} >> '${slashed(ran)}'`;
  // A relative path in the person's own settings reaches into the branch.
  appendFileSync(world.settings, "[core]\n\thooksPath = .githooks\n");
  world.write(".githooks/post-index-change", `#!/bin/sh\n${trap("branch")}\n`);
  git(world.repoDir, "config", "core.fsmonitor", trap("fsmonitor"));
  git(world.repoDir, "config", "filter.trap.clean", `${trap("clean")}; cat`);
  world.write("a.txt", "two\n");
  await stage(world);
  expect(existsSync(ran)).toBe(false);
});

test("a filter of the person's own never runs on the work", async () => {
  const ran = join(world.root, "ran");
  appendFileSync(world.settings, `[filter "own"]\n\tclean = "echo x >> '${slashed(ran)}'; cat"\n`);
  tracked(world, { ".gitattributes": "*.txt filter=own\n" });
  rmSync(ran, { force: true });
  world.write("a.txt", "two\n");
  await expect(stage(world)).rejects.toEqual(refused(said.UNSUPPORTED_FILE));
  expect(existsSync(ran)).toBe(false);
});

describe("a file git would filter", () => {
  // Set only in the repository, as git-crypt and `git lfs install --local` do.
  const local = () => git(world.repoDir, "config", "filter.crypt.clean", "false");

  test.each([
    ["the branch's attributes", () => tracked(world, { ".gitattributes": "*.txt filter=crypt\n" })],
    ["attributes the agent added", () => world.write(".gitattributes", "*.txt filter=crypt\n")],
    [
      "the checkout's own attributes",
      () => writeFileSync(join(world.repoDir, ".git", "info", "attributes"), "*.txt filter=crypt\n"),
    ],
  ])("by %s is refused when it changed", async (_, mark) => {
    local();
    mark();
    world.write("a.txt", "two\n");
    await expect(stage(world)).rejects.toEqual(refused(said.UNSUPPORTED_FILE));
  });

  test("is refused even when the agent took the attribute out", async () => {
    tracked(world, { ".gitattributes": "*.txt filter=crypt\n" });
    world.write(".gitattributes", "");
    world.write("a.txt", "two\n");
    await expect(stage(world)).rejects.toEqual(refused(said.UNSUPPORTED_FILE));
  });

  test("is left as it was when nobody wrote it, and refused when only its time changed", async () => {
    // The branch holds the file sealed and the worktree holds it open, as with git-crypt.
    for (const which of ["clean", "smudge"]) git(world.repoDir, "config", `filter.crypt.${which}`, "tr a-z n-za-m");
    world.write(".gitattributes", "s.enc filter=crypt\n");
    world.write("s.enc", "plain\n");
    utimesSync(at("s.enc"), new Date(0), new Date(0));
    tracked(world, {});
    world.write("new.md", "x\n");
    expect(await stage(world)).toEqual(["A\tnew.md"]);
    utimesSync(at("s.enc"), new Date(1000), new Date(1000));
    await expect(stage(world)).rejects.toEqual(refused(said.UNSUPPORTED_FILE));
  });
});

test("what the worktree's index already holds is checked like anything else", async () => {
  world.write(".env", "K=1\n");
  git(world.place.worktree, "add", ".env");
  await expect(stage(world)).rejects.toEqual(refused(said.CREDENTIAL_FILE));
  git(world.place.worktree, "rm", "--cached", "--quiet", ".env");
  git(world.place.worktree, "add", "--intent-to-add", ".env");
  await expect(stage(world)).rejects.toEqual(refused(said.CREDENTIAL_FILE));
});

describe("files that are not committed", () => {
  const nested = () => {
    git(world.place.worktree, "init", "--quiet", "nested");
    git(at("nested"), "commit", "--quiet", "--allow-empty", "-m", "x");
  };
  const many = () => {
    for (let i = 0; i <= FILES_MAX; i++) writeFileSync(at(`f${i}`), "");
  };
  // Windows takes these names only with the prefix that switches its own rules off.
  const odd = (name: string) => () =>
    writeFileSync(process.platform === "win32" ? `\\\\?\\${world.place.worktree}\\${name}` : at(name), "x");
  const cases: [string, () => void, string][] = [
    ["a very large file", () => writeFileSync(at("big.txt"), Buffer.alloc(FILE_MAX + 1)), said.TOO_LARGE],
    ["too many files", many, said.TOO_LARGE],
    ["a new private key", () => writeFileSync(at("id_ed25519"), "k\n"), said.CREDENTIAL_FILE],
    ["a new file in .aws", () => world.write(".aws/credentials", "k\n"), said.CREDENTIAL_FILE],
    ["a repository inside", nested, said.UNSUPPORTED_FILE],
    ["a name ending in a dot", odd("dot."), said.UNSUPPORTED_FILE],
  ];
  test.each(cases)("%s", async (_, make, told) => {
    make();
    await expect(stage(world)).rejects.toEqual(refused(told));
    expect(told).not.toContain(world.root);
  });

  test("a sample, and a tracked file named like a secret, are staged", async () => {
    tracked(world, { ".npmrc": "a=1\n" });
    world.write(".npmrc", "a=2\n");
    world.write(".env.example", "K=\n");
    expect(await stage(world)).toEqual(["A\t.env.example", "M\t.npmrc"]);
  });
});

describe("links and submodules", () => {
  const outside = () => {
    mkdirSync(join(world.root, "private"));
    writeFileSync(join(world.root, "private", "x.txt"), "private\n");
    return join(world.root, "private");
  };
  const entry = (mode: string, sha: string, path: string) => {
    git(world.place.worktree, "update-index", "--add", "--cacheinfo", `${mode},${sha},${path}`);
    git(world.place.worktree, "commit", "--quiet", "-m", path);
  };

  test("a tracked folder that became a junction is refused, and an ignored junction is not", async () => {
    symlinkSync(outside(), at("build"), "junction");
    tracked(world, { "d/x.txt": "x\n" });
    world.write("a.txt", "two\n");
    expect(await stage(world)).toEqual(["M\ta.txt"]);
    rmSync(at("d"), { recursive: true });
    symlinkSync(join(world.root, "private"), at("d"), "junction");
    await expect(stage(world)).rejects.toEqual(refused(said.LINK_IN_WORK));
  });

  test("a tracked link that changed is refused", async () => {
    // As where links are checked out as plain files, as on Windows: elsewhere a changed one is a link or a new file.
    git(world.repoDir, "config", "core.filemode", "false");
    world.write("to", "a.txt");
    entry("120000", git(world.place.worktree, "hash-object", "-w", "to"), "to");
    world.write("to", "elsewhere");
    await expect(stage(world)).rejects.toEqual(refused(said.LINK_IN_WORK));
  });

  test("a submodule that nobody checked out is left as it is", async () => {
    mkdirSync(at("sub"));
    entry("160000", git(world.repoDir, "rev-parse", "HEAD"), "sub");
    world.write("a.txt", "two\n");
    expect(await stage(world)).toEqual(["M\ta.txt"]);
  });

  test("a submodule with another commit checked out is refused, not removed", async () => {
    mkdirSync(at("sub"));
    entry("160000", git(world.repoDir, "rev-parse", "HEAD"), "sub");
    git(at("sub"), "init", "--quiet");
    git(at("sub"), "commit", "--quiet", "--allow-empty", "-m", "other");
    await expect(stage(world)).rejects.toEqual(refused(said.UNSUPPORTED_FILE));
  });

  test("an executable file stays one", async () => {
    world.write("s.sh", "1\n");
    git(world.place.worktree, "add", "s.sh");
    git(world.place.worktree, "update-index", "--chmod=+x", "s.sh");
    git(world.place.worktree, "commit", "--quiet", "-m", "s");
    if (process.platform !== "win32") chmodSync(at("s.sh"), 0o755);
    world.write("s.sh", "2\n");
    const made = await deliveryGit(ownWorktree(world.place));
    try {
      const tree = await stageWork(made, world.place.worktree, git(world.repoDir, "rev-parse", "wboard-7"));
      expect(await made.run(["ls-tree", tree, "s.sh"])).toStartWith("100755 ");
    } finally {
      made.remove();
    }
  });
});

test("names Windows cannot hold are refused", () => {
  for (const path of ["nul", "a/AUX.txt", "com1", "dot.", "trail /x"])
    expect(() => checkName(path)).toThrow(expect.objectContaining({ said: said.UNSUPPORTED_FILE }));
  for (const path of [".env", "null.txt", "a.dot.md", "console/x"]) checkName(path);
});

test("names that hold secrets by custom", () => {
  const secret = [
    ".env",
    ".env.local",
    ".envrc",
    ".npmrc",
    ".pypirc",
    ".netrc",
    ".git-credentials",
    "a/.aws/credentials",
  ];
  const more = [".docker/config.json", "k.p8", "x.tfvars", "x.tfstate", "x.tfstate.backup", "service-account-ci.json"];
  for (const path of [...secret, ...more, "secrets.json", "credentials.json", "id_rsa", "a/key.pem"])
    expect(isSecret(path)).toBe(true);
  for (const path of [".env.example", "secrets.sample.json", "x.template.tfvars", "config.json", "docs/credentials.md"])
    expect(isSecret(path)).toBe(false);
});

test("nothing is left of the private git folder", async () => {
  await stage(world);
  expect(readdirSync(join(world.repoDir, ".git", "wboard", "deliver"))).toEqual([]);
});

test("unchanged files do not count as changes", async () => {
  tracked(world, { "same.txt": "x\n" });
  world.write("a.txt", "two\n");
  const head = git(world.repoDir, "rev-parse", "wboard-7");
  const made = await deliveryGit(ownWorktree(world.place));
  try {
    await made.run(["read-tree", head]);
    expect(await made.run(["ls-files", "-z", "--modified"])).toBe("a.txt\0");
  } finally {
    made.remove();
  }
});
