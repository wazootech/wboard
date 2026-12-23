import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ChangeLink, ChangeOpener, ChangeText } from "@/core/scm/provider.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import { deliver, type Delivery } from "@/host/deliver.ts";
import { ensureWorktree, execSync } from "@/host/launch.ts";
import { placeTask } from "@/host/plan.ts";
import { git } from "./reviewer-repo.ts";

/** PULLS is where the fake provider's pull requests live. */
export const PULLS = "https://github.com/acme/app/pull";

/** fakeChanges is a ChangeOpener that keeps its pull requests in memory; `fail` makes opening throw. */
export function fakeChanges() {
  const opened: ChangeText[] = [];
  const links: ChangeLink[] = [];
  const state = { fail: false, remote: true };
  const changes: ChangeOpener = {
    directory: { resolve: async () => ({ repo: "repo_1" }) as unknown as RepoRef, locatorOf: () => "acme/app" },
    // A URL named for another repository is not this one.
    pushUrl: (_, configured) => (state.remote && configured && !/private/.test(configured) ? configured : undefined),
    findFrom: async () => [...links],
    openFrom: async (_, text) => {
      if (state.fail) throw new Error("GitHub returned HTTP 500 for /pulls");
      opened.push(text);
      const link = { id: "9", url: `${PULLS}/9`, open: true, head: "" };
      links.push(link);
      return link;
    },
  };
  return { changes, opened, links, state };
}

/**
 * deliveryWorld is a host's `repos/app` checkout with a local bare origin and the worktree of `acme/app#7`, in a
 * temporary folder. The host's global git settings are a file of its own, which `config` adds to.
 */
export function deliveryWorld() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wboard-deliver-")));
  const settings = join(root, "gitconfig");
  const before = { ...process.env };
  writeFileSync(settings, "[user]\n\tname = ada\n\temail = ada@example.invalid\n");
  process.env.GIT_CONFIG_GLOBAL = settings;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  const repoDir = join(root, "repos", "app");
  mkdirSync(seed);
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  git(seed, "init", "--quiet", "--initial-branch=main");
  writeFileSync(join(seed, "a.txt"), "one\n");
  writeFileSync(join(seed, "gone.txt"), "gone\n");
  writeFileSync(join(seed, ".gitignore"), "build/\n");
  git(seed, "add", "-A");
  git(seed, "commit", "--quiet", "-m", "base");
  git(seed, "push", "--quiet", origin, "main");
  git(root, "clone", "--quiet", origin, repoDir);
  const place = placeTask({ org: "acme", host: { root, harnesses: {} } }, "acme/app#7", () => true);
  ensureWorktree(place, execSync);
  const fake = fakeChanges();
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(place.worktree, path)), { recursive: true });
    writeFileSync(join(place.worktree, path), text);
  };
  const run = (extra: Partial<Delivery> = {}) =>
    deliver({
      place,
      run: "hr_1",
      agent: "codex",
      asked: { title: "Fix the thing", description: "It works now." },
      changes: fake.changes,
      log: () => {},
      stopped: () => false,
      ...extra,
    });
  /** pushed is what the origin's task branch holds, or nothing. */
  const pushed = () => git(origin, "for-each-ref", "--format=%(objectname)", `refs/heads/${place.branch}`);
  const remove = () => {
    for (const name of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"])
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  };
  return { ...fake, root, origin, repoDir, place, settings, write, run, pushed, remove };
}
