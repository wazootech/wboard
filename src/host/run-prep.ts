import { GIT_FAILED } from "@/core/scm/host-failures.ts";
import { join } from "node:path";
import { agentFor } from "@/agent/registry.ts";
import { readMaterialFrom } from "@/backend/review-policy/material.ts";
import { pullIn } from "@/backend/review-policy/pull.ts";
import type { ReviewSource } from "@/core/scm/review-source.ts";
import type { ChangeOpener } from "@/core/scm/provider.ts";
import { ownWorktree } from "@/host/deliver-worktree.ts";
import { type FindingsStore, RUN_ID } from "@/host/findings.ts";
import type { Isolate } from "@/host/no-credentials.ts";
import type { Checkout, ReviewCheckout } from "@/host/review-clone.ts";
import { ensureWorktree, type Exec } from "@/host/launch.ts";
import { type Place, PlanError } from "@/host/plan.ts";
import { readWithRetry } from "@/host/read-retry.ts";
import { fixerPrompt, type IssueText, reviewerPrompt, writerPrompt } from "@/host/prompts.ts";
import { roleInstructions } from "@/host/role-instructions.ts";
import type { RunMessage } from "@/presence/run-wire.ts";

/** PrepDeps is what preparing a review-loop run on a host touches, replaceable in tests. */
export interface PrepDeps {
  exec: Exec;
  exists: (path: string) => boolean;
  /** source reads a reviewer's material from the task's provider with the person's own credential. */
  source: ReviewSource;
  findings: FindingsStore;
  /** changes finds and opens pull requests, for an agent whose work the host delivers (#399). */
  changes?: ChangeOpener;
  /** isolate withholds the person's GitHub credentials from a reviewer. */
  isolate: Isolate;
  /** checkout makes a reviewer's own clone at the pull request's head. */
  checkout: Checkout;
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
  /** clone is a reviewer's checkout, which the run checks for changes and then removes. */
  clone?: ReviewCheckout;
}

/** checkoutHead fetches the pull request's head and makes a reviewer's own clone of it beside the writer's worktree. */
function checkoutHead(place: Place, cwd: string, sha: string, pull: number, deps: PrepDeps): ReviewCheckout {
  const fetched = deps.exec(["git", "-C", place.repoDir, "fetch", "origin", `pull/${pull}/head`]);
  if (fetched.code !== 0) throw new PlanError(`could not fetch the pull request: ${fetched.stderr}`, GIT_FAILED);
  const old = `${place.worktree}-review`;
  if (deps.exists(old))
    deps.log(`${old} is an old review worktree that wboard no longer uses; remove it with \`git worktree remove\``);
  return deps.checkout(place.repoDir, cwd, sha, deps.log);
}

/** issueFor reads the work item's words for an agent that has no network to read them with. */
async function issueFor({ task, repo, number }: Place, deps: PrepDeps): Promise<IssueText> {
  const found = await deps.source.directory.resolve(`${task.split("/")[0]}/${repo}`);
  if (!found) throw new PlanError(`the repository of ${task} is not visible`);
  const item = { repo: found, kind: "issue" as const, id: String(number) };
  return readWithRetry(() => deps.source.reader.readWorkItemText(item), deps);
}

/**
 * prepareRole readies one role's run (#256). A writer works in the task's worktree. A reviewer reads the issue and
 * diff with the person's token at the head wboard bound it to, which it gets in a clone of its own, and runs without
 * the person's GitHub credentials.
 * A fixer works in the task's worktree with the findings its reviewer left on this machine, or, when they are gone,
 * the verdict's summary.
 */
export async function prepareRole(message: RunMessage, place: Place, deps: PrepDeps): Promise<Prepared> {
  const { role, budgetCents } = message;
  const { task, worktree } = place;
  // A reviewer never gets a role's instructions: a role must not steer its own review.
  const text = role.kind === "reviewer" ? undefined : roleInstructions(message.instructions, place, deps);
  // An agent that only edits files gets the issue in its prompt. A model wrote what an earlier run left in its
  // worktree, so no git runs there before it is checked to be wboard's own still.
  const hostDelivers = role.kind !== "reviewer" && !agentFor(message.harness).capabilities.delivers;
  if (hostDelivers && deps.exists(worktree)) ownWorktree(place);
  const issue = hostDelivers ? await issueFor(place, deps) : undefined;
  // The host pushes for it, so it gets the person's GitHub credentials no more than a reviewer does: its sandbox may
  // not hold the network back, and its commands inherit this environment.
  const held = hostDelivers ? { env: deps.isolate(place.repoDir) } : {};
  if (role.kind === "writer") {
    ensureWorktree(place, deps.exec, deps.exists);
    const warning = await deps.assign(task);
    if (warning) deps.log(warning);
    return { cwd: worktree, prompt: writerPrompt(task, budgetCents, worktree, text, issue), ...held };
  }
  if (role.kind === "fixer") {
    const findings = deps.findings.load(place.repoDir, role.reviewerRun)?.trim() || role.summary?.trim();
    if (!findings) throw new PlanError("the reviewer's findings are not on this machine, and it left no summary");
    // No hooks: a relative `core.hooksPath` would run the branch's own on the host.
    const off = `core.hooksPath=${join(place.repoDir, ".git", "wboard", "no-hooks")}`;
    const exec: Exec = ([program = "git", ...args]) => deps.exec([program, "-c", off, ...args]);
    ensureWorktree(place, exec, deps.exists);
    // Best effort: the branch may have moved since the writer ran here; the fixer pulls again if it must.
    exec(["git", "-C", worktree, "pull", "--ff-only", "origin", place.branch]);
    const ask = { task, pullRequest: role.pullRequest, round: role.round, budgetCents };
    return { cwd: worktree, prompt: fixerPrompt(ask, findings, worktree, text, issue), ...held };
  }
  const pull = pullIn(task, role.pullRequest);
  if (pull === undefined) throw new PlanError("the pull request is not in the work item's repository");
  const material = await readWithRetry(() => readMaterialFrom(task, pull, deps.source), deps);
  if (role.head && material.headSha !== role.head)
    throw new PlanError(`the pull request moved past ${role.head.slice(0, 12)} after the review was asked`);
  if (!RUN_ID.test(message.id)) throw new PlanError(`not a run ID: ${message.id.slice(0, 40)}`);
  const cwd = `${worktree}-review-${message.id}`;
  // Before the clone: nothing would remove it if this failed after.
  const env = deps.isolate(place.repoDir);
  const clone = checkoutHead(place, cwd, material.headSha, pull, deps);
  const ask = { task, pullRequest: role.pullRequest, round: role.round, maxRounds: role.maxRounds };
  return { cwd, prompt: reviewerPrompt(ask, material, cwd), env, clone };
}
