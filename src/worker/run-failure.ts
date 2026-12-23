import { SPOILED } from "@/agent/reason.ts";
import { hostPlace } from "@/backend/host-adapter.ts";
import { anthropicWords, INSIDE } from "@/backend/our-words.ts";
import type { Failure } from "@/core/board.ts";
import { isFinal } from "@/core/lifecycle.ts";
import type { RunRecord } from "@/core/run.ts";
import * as hostFailures from "@/core/scm/host-failures.ts";
import { GITHUB_UNREAD } from "@/core/scm/note.ts";
import { type CardRepos, UNREGISTERED } from "@/worker/card-repos.ts";
import { LOST } from "@/presence/run-wire.ts";
import { NEVER_TAKEN, WENT_QUIET } from "@/worker/host-runs.ts";

/**
 * Why a card's last writer run failed (#536). A stored reason can hold an error's or an agent's own text, so only
 * wboard's own sentences show as they are, a few known failures are put in wboard's words, and the rest is not shown.
 * A host's reason is never trusted: hosts up to 0.1.2 send git's stderr, local paths and all, as theirs.
 */

/** NOT_SHOWN stands for a reason that may not be wboard's own. */
export const NOT_SHOWN = "it ended in an error that is not shown here";

const EXACT = new Set<string>([
  // All of them, so a new one shows without a change here.
  ...Object.values(hostFailures),
  GITHUB_UNREAD,
  INSIDE,
  LOST,
  WENT_QUIET,
  NEVER_TAKEN,
  SPOILED,
  "the session never started",
  "its lease lapsed without a heartbeat",
]);

// A host's sentence for an agent that failed, which names no next step of its own.
const EXITED = /^[\w.-]+ ended in an error \(exit code \d+\)$/;

// wboard's sentences that name a host, a harness or a count. Each name is one word, so no other text gets through.
const SHAPES = [
  /^the host [\w.-]+ was gone for \d+ minutes without a word(: the host never took the run)?$/,
  /^the host [\w.-]+ is not connected$/,
  /^this host has no headless command for ([\w.-]+); add host\.runs\.\1 to wboard\.yml$/,
  /^this host runs only [\w-]+'s runs$/,
  /^the (run|session) did not start(; try Start again)?$/,
  // A path in the repository, which holds no space, then HIDDEN_CHANGE.
  new RegExp(`^…?[\\w.()[\\]+/-]{1,90} ${hostFailures.HIDDEN_CHANGE.replace(/[().]/g, "\\$&")}$`),
];

// A usage limit's sentence names the day it ends, so any day stands for the same sentence.
const DAY = /\d{4}-\d{2}-\d{2}/;
const SOME_DAY = "0000-00-00";

/** anthropicSentences is every sentence `anthropicWords` can give, asked of it rather than copied. */
function anthropicSentences(): Set<string> {
  const said = new Set([anthropicWords({ message: "" })]);
  for (let status = 400; status < 600; status++)
    for (const message of ["", "usage limit", `usage limit, regain access on ${SOME_DAY}`])
      said.add(anthropicWords({ status, message }));
  return said;
}
const ANTHROPIC = anthropicSentences();

// Failures whose text quotes a path or a program's output, and a backend's codes.
const PLAIN: [RegExp, string][] = [
  [/^no checkout of /, hostFailures.NO_CHECKOUT],
  [/^could not (fetch origin|create the worktree)/, hostFailures.GIT_FAILED],
  [/: (command not found|cannot be started without a shell)$/, hostFailures.NO_PROGRAM],
  [/^blocked: /, "the agent stopped as blocked"],
  [/^retries_exhausted$/, "the model provider kept failing, and the run gave up"],
  [/^budget_reached$/, "it ran out of budget"],
  [/^refusal$/, "the model refused the work"],
];

/** elsewhere stands for a host run's reason that may not be wboard's own: the host's log has it. */
const elsewhere = (machine: string) => `the log on ${/^[\w.-]+$/.test(machine) ? machine : "its host"} says why`;

/** shownReason is what a card may say of a run's stored reason; `machine` is the host it ran on, if it ran on one. */
export function shownReason(reason = "", machine?: string): string {
  const ours = EXACT.has(reason) || ANTHROPIC.has(reason.replace(DAY, SOME_DAY));
  if (ours || SHAPES.some((shape) => shape.test(reason))) return reason;
  if (EXITED.test(reason)) return machine === undefined ? reason : `${reason}; ${elsewhere(machine)}`;
  return PLAIN.find(([shape]) => shape.test(reason))?.[1] ?? (machine === undefined ? NOT_SHOWN : elsewhere(machine));
}

// A person's Stop has its own answer on the card, also when the stop itself gave up.
const stopped = (run: RunRecord) => run.reason === "stopped" || !!run.reason?.startsWith("retraction");

/**
 * failureLines is, for each work item whose latest writer run failed, why. `runs` are oldest first. A run started since
 * that is live or completed takes the line away. A line carries its run's repository, when the run has one stored.
 */
export function failureLines(runs: readonly RunRecord[], repos: CardRepos = UNREGISTERED): Record<string, Failure> {
  const lines: Record<string, Failure> = {};
  for (const run of runs) {
    const writer = !run.review && !run.fixes;
    if (!isFinal(run.state) || run.state === "completed") delete lines[run.task];
    else if (!writer) continue;
    else if (run.state === "stopped" || stopped(run)) delete lines[run.task];
    else {
      // A run its backend never took has no host to name: that machine got nothing.
      const why = shownReason(run.reason, run.nativeId ? hostPlace(run.meta)?.machine : undefined);
      const keys = repos(run.id)?.keys;
      lines[run.task] = { why, ...(keys && { keys }) };
    }
  }
  return lines;
}
