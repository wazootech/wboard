import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ensureWorktree, execSync } from "@/host/launch.ts";
import { placeTask } from "@/host/plan.ts";
import { git } from "./reviewer-repo.ts";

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
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(place.worktree, path)), { recursive: true });
    writeFileSync(join(place.worktree, path), text);
  };
  const remove = () => {
    for (const name of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"])
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  };
  return { root, origin, repoDir, place, settings, write, remove };
}
