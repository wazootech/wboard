import { readMaterialFrom } from "@/backend/review-policy/material.ts";
import { pullIn } from "@/backend/review-policy/pull.ts";
import type { ReviewSource } from "@/core/scm/review-source.ts";
import type { FindingsStore } from "@/host/findings.ts";
import type { Isolate } from "@/host/no-credentials.ts";
import { ensureWorktree, type Exec } from "@/host/launch.ts";
import { type Place, PlanError } from "@/host/plan.ts";
import { readWithRetry } from "@/host/read-retry.ts";
import { fixerPrompt, reviewerPrompt, writerPrompt } from "@/host/prompts.ts";
import { roleInstructions } from "@/host/role-instructions.ts";
import type { RunMessage } from "@/presence/run-wire.ts";

/** PrepDeps is what preparing a review-loop run on a host touches, replaceable in tests. */
export interface PrepDeps {
  exec: Exec;
  exists: (path: string) => boolean;
  /** source reads a reviewer's material from the task's provider with the person's own credential. */
  source: ReviewSource;
  findings: FindingsStore;
  /** isolate withholds the person's GitHub credentials from a reviewer. */
  isolate: Isolate;
  /** show reads a file at a commit from a clone (`git show <sha>:<path>`); a role's instructions need it. */
  show?: (repoDir: string, sha: string, path: string) => string | undefined;
  /** assign assigns the task to the host's login when nobody has it, and returns a warning when it could not. */
  assign: (task: string) => Promise<string | undefined>;
  log: (line: string) => void;
  /** alive reports the run as running while a read waits to try again (#374). */
  alive?: () => void;
  /** sleep waits between tries of a read; tests replace it. */
  sleep?: (ms: number) => Promise<void>;
}

/** Prepared is a run ready to launch: the folder it runs in, the prompt it gets, and any environment it needs. */
export interface Prepared {
  cwd: string;
  prompt: string;
  env?: Record<string, string>;
}

/** checkoutHead checks the pull request's head out, detached, in a reviewer's own worktree beside the writer's. */
function checkoutHead(place: Place, cwd: string, sha: string, pull: number, deps: PrepDeps): void {
  const fetched = deps.exec(["git", "-C", place.repoDir, "fetch", "origin", `pull/${pull}/head`]);
  if (fetched.code !== 0) throw new PlanError(`could not fetch the pull request: ${fetched.stderr}`);
  const argv = deps.exists(cwd)
    ? ["git", "-C", cwd, "checkout", "--detach", sha]
    : ["git", "-C", place.repoDir, "worktree", "add", "--detach", cwd, sha];
  const result = deps.exec(argv);
  if (result.code !== 0) throw new PlanError(`could not check out the pull request's head: ${result.stderr}`);
}

/**
 * prepareRole readies one role's run (#256). A writer works in the task's worktree. A reviewer reads the issue and
 * diff with the person's token at the head wboard bound it to, which it checks out in a `-review` worktree, and runs
 * without the person's GitHub credentials.
 * A fixer works in the task's worktree with the findings its reviewer left on this machine, or, when they are gone,
 * the verdict's summary.
 */
export async function prepareRole(message: RunMessage, place: Place, deps: PrepDeps): Promise<Prepared> {
  const { role, budgetCents } = message;
  const { task, worktree } = place;
  // A reviewer never gets a role's instructions: a role must not steer its own review.
  const text = role.kind === "reviewer" ? undefined : roleInstructions(message.instructions, place, deps);
  if (role.kind === "writer") {
    ensureWorktree(place, deps.exec, deps.exists);
    const warning = await deps.assign(task);
    if (warning) deps.log(warning);
    return { cwd: worktree, prompt: writerPrompt(task, budgetCents, worktree, text) };
  }
  if (role.kind === "fixer") {
    const findings = deps.findings.load(place.repoDir, role.reviewerRun)?.trim() || role.summary?.trim();
    if (!findings) throw new PlanError("the reviewer's findings are not on this machine, and it left no summary");
    ensureWorktree(place, deps.exec, deps.exists);
    // Best effort: the branch may have moved since the writer ran here; the fixer pulls again if it must.
    deps.exec(["git", "-C", worktree, "pull", "--ff-only", "origin", place.branch]);
    const ask = { task, pullRequest: role.pullRequest, round: role.round, budgetCents };
    return { cwd: worktree, prompt: fixerPrompt(ask, findings, worktree, text) };
  }
  const pull = pullIn(task, role.pullRequest);
  if (pull === undefined) throw new PlanError("the pull request is not in the work item's repository");
  const material = await readWithRetry(() => readMaterialFrom(task, pull, deps.source), deps);
  if (role.head && material.headSha !== role.head)
    throw new PlanError(`the pull request moved past ${role.head.slice(0, 12)} after the review was asked`);
  const cwd = `${worktree}-review`;
  checkoutHead(place, cwd, material.headSha, pull, deps);
  const ask = { task, pullRequest: role.pullRequest, round: role.round, maxRounds: role.maxRounds };
  return { cwd, prompt: reviewerPrompt(ask, material, cwd), env: deps.isolate(place.repoDir) };
}
