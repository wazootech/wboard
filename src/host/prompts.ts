import { branchFor, goalFor } from "@/backend/goal.ts";
import { fixGoalFor } from "@/backend/review-policy/fixer.ts";
import { type Material, materialText } from "@/backend/review-policy/material.ts";
import { reviewGoalFor } from "@/backend/review-policy/verdict.ts";

/**
 * The prompts a host builds for review-loop runs (#256), with the same functions the cloud uses, so a role means the
 * same wherever it runs. Only the checkout differs: a cloud session's is /workspace/repo, a host's is its worktree.
 */

const CLOUD_REPO = "/workspace/repo";
const CLOUD_GH = "`gh` is signed in through GH_TOKEN";

/** TOOL_HINT tells a host run that a refused command is not a blocker when an allowed tool can do the work. */
export const TOOL_HINT =
  "A refused command is not a blocker if an allowed tool can do the same work. Use Edit for changes to files, with replace-all for renames. Report BLOCKED only when no allowed tool can do it.";

/** localized points a cloud goal at the host's worktree and the person's own `gh`. */
export const localized = (goal: string, cwd: string): string =>
  goal.replaceAll(CLOUD_REPO, cwd).replaceAll(CLOUD_GH, "`gh` is signed in as the person you work for");

/** writerPrompt is a writer's goal on a host. */
export const writerPrompt = (task: string, budgetCents: number, cwd: string): string =>
  `${localized(goalFor(task, branchFor(task), budgetCents), cwd)}\n\n${TOOL_HINT}`;

/** ReviewerAsk is what a reviewer run is told: the task, its pull request, the round, and the last round. */
export interface ReviewerAsk {
  task: string;
  pullRequest: string;
  round: number;
  maxRounds: number;
}

/**
 * reviewerPrompt is a reviewer's goal on a host: the cloud's goal and material, and where the pull request's head is
 * checked out for reading.
 */
export function reviewerPrompt(ask: ReviewerAsk, material: Material, cwd: string): string {
  const local = `The pull request's head commit is checked out at ${cwd} for reading; change nothing there.`;
  return `${reviewGoalFor(ask)}\n\n${local}\n\n${materialText(ask.task, material)}`;
}

/** FixerAsk is what a fixer run is told: the task, its pull request, the round it answers, and its budget. */
export interface FixerAsk {
  task: string;
  pullRequest: string;
  round: number;
  budgetCents: number;
}

/** fixerPrompt is a fixer's goal on a host, with the reviewer's findings fenced as data. */
export const fixerPrompt = (ask: FixerAsk, findings: string, cwd: string): string =>
  `${localized(fixGoalFor({ ...ask, findings }), cwd)}\n\n${TOOL_HINT}`;
