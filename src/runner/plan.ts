import { join } from "node:path";
import type { RunnerConfig } from "@/config/types.ts";
import { parseTaskId } from "@/core/task.ts";

/** Launch is everything needed to start one session: where, what to run, and with which environment. */
export interface Launch {
  task: string;
  harness: string;
  repoDir: string;
  worktree: string;
  branch: string;
  argv: string[];
  env: Record<string, string>;
  session: string;
}

/** PlanError is a start the runner refuses. */
export class PlanError extends Error {}

/** startPrompt is the fixed prompt a session starts with. It is built here, never taken from the server. */
export function startPrompt(task: string): string {
  return [
    `Work on the GitHub task ${task}. wboard has claimed it for you.`,
    "Read the issue, make the change in this worktree, and open a pull request that closes it.",
    "Call wboard_update with a one-line note at each milestone, and wboard_release when you stop.",
  ].join(" ");
}

/**
 * planLaunch checks a start request and works out the launch. It refuses a task outside `org`, a harness this runner
 * has no command for, and a repo with no checkout under `root/repos/`.
 */
export function planLaunch(
  config: { org: string; runner: RunnerConfig; machine: string },
  request: { task: string; harness: string },
  exists: (path: string) => boolean,
  now: number,
): Launch {
  const parsed = parseTaskId(request.task);
  if (!parsed) throw new PlanError(`not a task id: ${request.task}`);
  if (parsed.owner !== config.org.toLowerCase()) throw new PlanError(`${parsed.id} is outside ${config.org}`);
  const command = config.runner.harnesses[request.harness];
  if (!command) throw new PlanError(`no command for harness ${request.harness}`);
  const repoDir = join(config.runner.root, "repos", parsed.repo);
  if (!exists(join(repoDir, ".git"))) throw new PlanError(`no checkout of ${parsed.repo} at ${repoDir}`);
  const branch = `wboard-${parsed.number}`;
  const worktree = join(config.runner.root, "worktrees", parsed.repo, branch);
  const prompt = startPrompt(parsed.id);
  const fill = (part: string) =>
    part.replaceAll("{prompt}", prompt).replaceAll("{cwd}", worktree).replaceAll("{task}", parsed.id);
  const session = `run-${config.machine}-${parsed.repo}-${parsed.number}-${now.toString(36)}`.slice(0, 100);
  return {
    task: parsed.id,
    harness: request.harness,
    repoDir,
    worktree,
    branch,
    argv: command.map(fill),
    session,
    env: {
      WBOARD_TASK: parsed.id,
      WBOARD_SESSION: session,
      WBOARD_HARNESS: request.harness,
      WBOARD_AGENT: request.harness === "claude-code" ? "claude" : request.harness,
    },
  };
}
