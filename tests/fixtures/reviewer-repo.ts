import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "@/config/parse.ts";
import type { ReviewSource } from "@/core/scm/review-source.ts";
import { runProcess } from "@/host/headless.ts";
import { execSync } from "@/host/launch.ts";
import { withoutCredentials } from "@/host/no-credentials.ts";
import { reviewClone } from "@/host/review-clone.ts";
import { handleRun, type RunDeps } from "@/host/run.ts";
import type { HostStatus, RunMessage } from "@/presence/run-wire.ts";

/** git runs real git in `dir` and returns what it printed; it throws when git fails. */
export function git(dir: string, ...args: string[]): string {
  const id = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"];
  const ran = spawnSync("git", ["-C", dir, ...id, ...args], { encoding: "utf8" });
  if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
  return ran.stdout.trim();
}

const PULL = "https://github.com/acme/app/pull/2";

/**
 * reviewerRepo is a host's `repos/app` checkout in a temporary folder, with a local origin that holds pull request 2.
 * `review` runs the real `handleRun` for a reviewer whose agent is the script it is given, run by this runtime.
 */
export function reviewerRepo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "wboard-review-")));
  const origin = join(root, "origin");
  const repoDir = join(root, "repos", "app");
  mkdirSync(origin, { recursive: true });
  git(origin, "init", "--quiet", "--initial-branch=main");
  writeFileSync(join(origin, "a.txt"), "one\n");
  writeFileSync(join(origin, ".gitignore"), "build/\n");
  git(origin, "add", "-A");
  git(origin, "commit", "--quiet", "-m", "base");
  git(root, "clone", "--quiet", origin, repoDir);
  writeFileSync(join(origin, "a.txt"), "two\n");
  git(origin, "commit", "--quiet", "-am", "change");
  const head = git(origin, "rev-parse", "HEAD");
  git(origin, "update-ref", "refs/pull/2/head", head);
  const worktree = join(root, "worktrees", "app", "wboard-7");
  const logs: string[] = [];
  const source = {
    directory: { resolve: async () => ({ id: "1" }) },
    reader: {
      readChange: async () => ({
        status: "open",
        targetIsDefault: true,
        source: "wboard-7",
        changedCount: { state: "absent" },
        pin: { head: { id: head } },
      }),
      readWorkItemText: async () => ({ title: "t", body: "b" }),
      readPatch: async () => ({ text: "diff" }),
    },
  } as unknown as ReviewSource;
  const review = (script: string, extra: Partial<RunDeps> = {}): Promise<HostStatus> => {
    const agent = join(root, "agent.mjs");
    writeFileSync(
      agent,
      `import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
const git = (...args) => execFileSync("git", ["-c", "user.name=r", "-c", "user.email=r@example.invalid", ...args]);
${script}
console.log("BLOCKERS: 0\\nWBOARD: REVIEW MERGE");`,
    );
    const config = parseConfig({
      org: "acme",
      sources: [{ search: "x" }],
      server: "http://p",
      host: { root, harnesses: { any: ["any"] }, runs: { any: [process.execPath, agent] } },
    });
    const run: RunMessage = {
      type: "run",
      id: "hr_1",
      task: "acme/app#7",
      harness: "any",
      role: { kind: "reviewer", pullRequest: PULL, round: 1, maxRounds: 2 },
      model: "m",
      budgetCents: 100,
      by: "ada",
    };
    return handleRun(run, {
      config,
      login: "ada",
      exec: execSync,
      exists: existsSync,
      source,
      findings: { save: () => {}, load: () => undefined },
      isolate: withoutCredentials,
      checkout: reviewClone,
      assign: async () => undefined,
      log: (line) => void logs.push(line),
      process: runProcess,
      running: new Map(),
      report: () => {},
      ...extra,
    });
  };
  const remove = () => rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  return { root, repoDir, head, worktree, clone: `${worktree}-review-clone`, logs, review, remove };
}
