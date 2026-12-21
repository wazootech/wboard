import { join } from "node:path";
import type { HostConfig } from "@/config/types.ts";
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

/** PlanError is a start the host refuses. */
export class PlanError extends Error {}

/** startPrompt is the fixed prompt a session starts with. It is built here, never taken from the server. */
export function startPrompt(task: string): string {
  return [
    `Work on the GitHub work item ${task}. wboard has claimed it for you.`,
    "Read the issue, make the change in this worktree, and open a pull request that closes it.",
    "Call wboard_update with a one-line note at each milestone, and wboard_release when you stop.",
  ].join(" ");
}

/** Place is where a task's work happens on this host: its checkout, worktree, and branch. */
export interface Place {
  task: string;
  /** repo is the repository's name, without its owner. */
  repo: string;
  number: number;
  repoDir: string;
  worktree: string;
  branch: string;
}

/** placeTask works out where a task's work happens, refusing a task outside `org` or a repo with no checkout. */
export function placeTask(
  config: { org: string; host: HostConfig },
  task: string,
  exists: (path: string) => boolean,
): Place {
  const parsed = parseTaskId(task);
  if (!parsed) throw new PlanError(`not a work item ID: ${task}`);
  if (parsed.owner !== config.org.toLowerCase()) throw new PlanError(`${parsed.id} is outside ${config.org}`);
  const repoDir = join(config.host.root, "repos", parsed.repo);
  if (!exists(join(repoDir, ".git"))) throw new PlanError(`no checkout of ${parsed.repo} at ${repoDir}`);
  const branch = `wboard-${parsed.number}`;
  const worktree = join(config.host.root, "worktrees", parsed.repo, branch);
  return { task: parsed.id, repo: parsed.repo, number: parsed.number, repoDir, worktree, branch };
}

/** fillCommand replaces `{prompt}`, `{cwd}`, `{task}`, and `{model}` in each argument of a configured command. */
export function fillCommand(command: string[], values: { prompt: string; cwd: string; task: string; model?: string }) {
  const fill = (part: string) =>
    part
      .replaceAll("{prompt}", values.prompt)
      .replaceAll("{cwd}", values.cwd)
      .replaceAll("{task}", values.task)
      .replaceAll("{model}", values.model ?? "");
  return command.map(fill);
}

/**
 * planLaunch checks a start request and works out the launch. It refuses a task outside `org`, a harness this host
 * has no command for, and a repo with no checkout under `root/repos/`.
 */
export function planLaunch(
  config: { org: string; host: HostConfig; machine: string },
  request: { task: string; harness: string },
  exists: (path: string) => boolean,
  now: number,
): Launch {
  const place = placeTask(config, request.task, exists);
  const command = config.host.harnesses[request.harness];
  if (!command) throw new PlanError(`no command for harness ${request.harness}`);
  const { task, repoDir, worktree, branch } = place;
  const argv = fillCommand(command, { prompt: startPrompt(task), cwd: worktree, task });
  const session = `run-${config.machine}-${place.repo}-${place.number}-${now.toString(36)}`.slice(0, 100);
  return {
    task,
    harness: request.harness,
    repoDir,
    worktree,
    branch,
    argv,
    session,
    env: {
      WBOARD_TASK: task,
      WBOARD_SESSION: session,
      WBOARD_HARNESS: request.harness,
      WBOARD_AGENT: request.harness === "claude-code" ? "claude" : request.harness,
    },
  };
}
