import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { NOT_OWN_WORKTREE } from "@/core/scm/host-failures.ts";
import { type DeliveryGit, deliveryGit } from "@/host/deliver-git.ts";
import { ownWorktree } from "@/host/deliver-worktree.ts";
import { deliveryWorld } from "./fixtures/delivery-world.ts";
import { git } from "./fixtures/reviewer-repo.ts";

// Each test starts real git many times, which is slow on Windows.
setDefaultTimeout(120_000);

let world: ReturnType<typeof deliveryWorld>;
beforeEach(() => void (world = deliveryWorld()));
afterEach(() => world.remove());

const slashed = (path: string) => path.replaceAll("\\", "/");
const at = (path: string) => join(world.place.worktree, path);
const head = () => git(world.repoDir, "rev-parse", "wboard-7");

/** using makes the private git folder, hands it to `work`, and removes it. */
async function using<T>(work: (git: DeliveryGit) => Promise<T>): Promise<T> {
  const made = await deliveryGit(ownWorktree(world.place));
  try {
    return await work(made);
  } finally {
    made.remove();
  }
}

/** added reads the head into the private index and lists the files git would add. */
const added = () =>
  using(async (work) => {
    await work.run(["read-tree", head()]);
    return (await work.run(["ls-files", "-z", "--others", "--exclude-standard"])).split("\0").filter(Boolean);
  });

/** made is the commit of the head's own tree, as the private git would write it. */
const made = () => using(async (work) => (await work.run(["commit-tree", `${head()}^{tree}`, "-m", "x"])).trim());

test("the person's own fsmonitor and init template take no part", async () => {
  const ran = join(world.root, "ran");
  const template = join(world.root, "template", "info");
  mkdirSync(template, { recursive: true });
  writeFileSync(join(template, "exclude"), "hidden.txt\n");
  appendFileSync(world.settings, `[core]\n\tfsmonitor = "echo x >> '${slashed(ran)}'"\n`);
  appendFileSync(world.settings, `[init]\n\ttemplateDir = ${slashed(join(world.root, "template"))}\n`);
  rmSync(join(world.repoDir, ".git", "info", "exclude"), { force: true });
  world.write("hidden.txt", "x\n");
  expect(await added()).toEqual(["hidden.txt"]);
  expect(existsSync(ran)).toBe(false);
});

test("the repository's own files of ignored names and a relative excludes file hide what they hide", async () => {
  mkdirSync(join(world.repoDir, ".git", "info"), { recursive: true });
  writeFileSync(join(world.repoDir, ".git", "info", "exclude"), "mine.txt\n");
  git(world.repoDir, "config", "core.excludesfile", "my-excludes");
  world.write("my-excludes", "my-excludes\nalso.txt\n");
  for (const name of ["mine.txt", "also.txt", "new.txt"]) world.write(name, "x\n");
  expect(await added()).toEqual(["new.txt"]);
});

test("the repository's line endings and identity are kept", async () => {
  git(world.repoDir, "config", "core.autocrlf", "true");
  git(world.repoDir, "config", "user.name", "work");
  git(world.repoDir, "config", "user.email", "work@example.invalid");
  world.write("crlf.txt", "a\r\n");
  const blob = await using((work) => work.run(["hash-object", "-w", "--stdin", "--path=crlf.txt"], "a\r\n"));
  expect(git(world.repoDir, "cat-file", "-s", blob.trim())).toBe("2");
  expect(git(world.repoDir, "log", "-1", "--format=%an %ae %cn %ce", await made())).toBe(
    "work work@example.invalid work work@example.invalid",
  );
});

test("an inherited namespace, author or object folder is not passed on", async () => {
  Object.assign(process.env, { GIT_NAMESPACE: "other", GIT_AUTHOR_NAME: "nobody", GIT_DIR: world.root });
  try {
    await using(async (work) => {
      const printed = await work.repo(["var", "GIT_AUTHOR_IDENT"]);
      expect(printed.stdout).not.toContain("nobody");
      const listed = await work.remote(["ls-remote", world.origin, "refs/heads/main"]);
      expect(listed.stdout).toContain("refs/heads/main");
    });
  } finally {
    for (const name of ["GIT_NAMESPACE", "GIT_AUTHOR_NAME", "GIT_DIR"]) delete process.env[name];
  }
});

test("its git, and what that starts, waits for no person", async () => {
  appendFileSync(world.settings, '[alias]\n\tsays = "!echo $GIT_TERMINAL_PROMPT $GCM_INTERACTIVE"\n');
  expect(await using((work) => work.run(["says"]))).toBe("0 never\n");
});

test("a shallow checkout's history ends where it says", async () => {
  git(world.place.worktree, "commit", "--quiet", "--allow-empty", "-m", "more");
  writeFileSync(join(world.repoDir, ".git", "shallow"), `${head()}\n`);
  expect(await using((work) => work.run(["rev-list", head()]))).toBe(`${head()}\n`);
});

test("the worktree keeps an index of its own, whole, when the person splits theirs", async () => {
  appendFileSync(world.settings, "[core]\n\tsplitIndex = true\n");
  git(world.place.worktree, "update-index", "--split-index");
  await using((work) => work.keepIndex(head()));
  const admin = join(world.repoDir, ".git", "worktrees", "wboard-7");
  for (const name of readdirSync(admin)) if (name.startsWith("sharedindex.")) rmSync(join(admin, name));
  expect(git(world.place.worktree, "status", "--porcelain")).toBe("");
});

test("moving the worktree's index keeps what it knew of the files that stayed", async () => {
  git(world.place.worktree, "update-index", "--skip-worktree", "gone.txt");
  await using((work) => work.keepIndex(head()));
  expect(git(world.place.worktree, "ls-files", "-t", "gone.txt")).toBe("S gone.txt");
});

test("no hook that a setting names is left on for local commands, and the push keeps the person's", async () => {
  const ran = join(world.root, "ran");
  appendFileSync(world.settings, '[hook "mine"]\n\tevent = pre-push\n\tcommand = true\n');
  for (const [key, value] of [
    ["event", "reference-transaction"],
    ["command", `echo x >> '${slashed(ran)}'`],
  ])
    git(world.repoDir, "config", `hook.a=b.${key}`, value as string);
  await using(async (work) => {
    const get = async (...args: string[]) => (await work.repo(["config", ...args])).stdout.trim();
    for (const name of ["a=b", "mine"]) {
      expect(await get("--get", `hook.${name}.event`)).toBe("");
      expect(await get("--type=bool", "--get", `hook.${name}.enabled`)).toBe("false");
    }
    expect(await work.run(["config", "--get", "hook.mine.event"])).toBe("\n");
    expect((await work.theirs(["config", "--get", "hook.mine.event"])).stdout).toBe("\n");
    expect((await work.remote(["config", "--get", "hook.mine.event"])).stdout).toBe("pre-push\n");
    expect((await work.repo(["update-ref", "refs/heads/x", head()])).code).toBe(0);
  });
  // Only git 2.54 and later would have run it.
  expect(existsSync(ran)).toBe(false);
});

describe("a worktree that is not as wboard made it", () => {
  const dotGit = () => at(".git");
  const admin = () => join(world.repoDir, ".git", "worktrees", "wboard-7");
  const points = (to: string) => writeFileSync(dotGit(), `gitdir: ${slashed(to)}\n`);
  // Each case is right in all but the one thing that its name says.
  const cases: [string, () => void][] = [
    [
      "its .git file names a folder of the agent's, made to look like git's own",
      () => {
        world.write("mine/HEAD", "ref: refs/heads/wboard-7\n");
        world.write("mine/gitdir", `${slashed(dotGit())}\n`);
        points(at("mine"));
      },
    ],
    [
      "its .git file names another worktree's folder",
      () => {
        git(world.repoDir, "worktree", "add", "--quiet", "-b", "other", join(world.root, "other"));
        const other = join(world.repoDir, ".git", "worktrees", "other");
        writeFileSync(join(other, "HEAD"), "ref: refs/heads/wboard-7\n");
        points(other);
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
    ["a merge is under way", () => writeFileSync(join(admin(), "MERGE_HEAD"), `${head()}\n`)],
    ["a cherry-pick is under way", () => writeFileSync(join(admin(), "CHERRY_PICK_HEAD"), `${head()}\n`)],
    ["a revert is under way", () => writeFileSync(join(admin(), "REVERT_HEAD"), `${head()}\n`)],
    [
      "its folder is a link",
      () => {
        renameSync(world.place.worktree, `${world.place.worktree}-moved`);
        symlinkSync(`${world.place.worktree}-moved`, world.place.worktree, "junction");
      },
    ],
  ];
  // Windows needs a privilege to link a file; a pipe there would stop the whole host, so a link stands for it.
  test.skipIf(process.platform === "win32")("its .git is a link to a file that reads right", () => {
    renameSync(dotGit(), at("kept"));
    symlinkSync(at("kept"), dotGit());
    expect(() => ownWorktree(world.place)).toThrow(expect.objectContaining({ said: NOT_OWN_WORKTREE }));
  });

  test.each(cases)("%s", (_, change) => {
    expect(() => ownWorktree(world.place)).not.toThrow();
    change();
    expect(() => ownWorktree(world.place)).toThrow(expect.objectContaining({ said: NOT_OWN_WORKTREE }));
  });
});
