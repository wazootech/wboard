import { pullIn } from "@/backend/review-policy/pull.ts";
import * as said from "@/core/scm/host-failures.ts";
import type { ChangeLink, ChangeOpener } from "@/core/scm/provider.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import { checkUnpushed } from "@/host/deliver-check.ts";
import { type DeliveryGit, deliveryGit, originUrl } from "@/host/deliver-git.ts";
import { stageWork } from "@/host/deliver-stage.ts";
import { type Asked, changeBody, changeTitle, commitMessage, delivered } from "@/host/deliver-text.ts";
import { type OwnWorktree, ownWorktree } from "@/host/deliver-worktree.ts";
import { type Place, PlanError } from "@/host/plan.ts";

/**
 * Delivering a run's work for an agent that only edits files (#399): commit, push and, for a writer, the pull request.
 * The branch and the repository come from wboard's plan. It can be repeated after it stopped half way.
 */

/** Delivery is one run's work to deliver. */
export interface Delivery {
  place: Place;
  run: string;
  /** agent is the adapter's name for who did the work. */
  agent: string;
  /** pullRequest is the one a fixer answers; without it the run is a writer's. */
  pullRequest?: string;
  asked: Asked;
  changes: ChangeOpener;
  /** log writes a line in the host's log. */
  log: (line: string) => void;
  /** stopped says whether the server asked the run to stop; it is read before each step that others can see. */
  stopped: () => boolean;
}

const reading = async <T>(work: Promise<T>, told: string): Promise<T> =>
  work.catch((error: unknown) => {
    throw new PlanError(error instanceof Error ? error.message : String(error), told);
  });

const goOn = ({ stopped }: Delivery, next: string): void => {
  if (stopped()) throw new PlanError(`stopped before the ${next}`, "stopped");
};

async function text(ran: ReturnType<DeliveryGit["repo"]>, told: string): Promise<string> {
  const { code, stdout, stderr } = await ran;
  if (code !== 0) throw new PlanError(`git failed: ${stderr.trim()}`, told);
  return stdout.trim();
}

/** commit commits the worktree's changes on the branch, and answers nothing when there are none. */
async function commit(d: Delivery, git: DeliveryGit, own: OwnWorktree, head: string): Promise<string | undefined> {
  const tree = await stageWork(git, own.worktree, head);
  if (tree === (await git.run(["rev-parse", `${head}^{tree}`])).trim()) return undefined;
  goOn(d, "commit");
  const title = changeTitle(d.asked.title, `${d.agent}: work on ${d.place.task}`);
  // commit-tree runs no hook and signs nothing.
  const message = commitMessage(title, d.agent, d.run);
  const sha = (await git.run(["commit-tree", tree, "-p", head, "-F", "-"], message)).trim();
  await text(git.repo(["update-ref", `refs/heads/${d.place.branch}`, sha, head]), said.COMMIT_FAILED);
  // The commit is made: an index left behind only shows it as changes, so it does not stop the push.
  await git.keepIndex(sha).catch((error: unknown) => d.log(`wboard: run ${d.run} left its index behind: ${error}`));
  return sha;
}

/** Target is where a delivery pushes, and whether what `origin` was fetched from is that same repository. */
interface Target {
  url: string;
  tracked: boolean;
}

/** push commits and pushes what is new, and answers once the branch on the remote holds it. */
async function push(d: Delivery, own: OwnWorktree, { url, tracked }: Target, links: ChangeLink[]): Promise<void> {
  const ref = `refs/heads/${d.place.branch}`;
  const git = await deliveryGit(own);
  try {
    const head = await text(git.repo(["rev-parse", "--verify", `${ref}^{commit}`]), said.COMMIT_FAILED);
    // HEAD too: it tells which of the default branch's commits the target holds.
    const listed = await git.remote(["ls-remote", url, "HEAD", ref]);
    if (listed.code !== 0) throw new PlanError(`could not read the remote: ${listed.stderr}`, said.PUSH_REJECTED);
    const tips = listed.stdout.split("\n").map((line) => line.split("\t"));
    const there = tips.find(([, name]) => name === ref)?.[0] ?? "";
    const held = tips.flatMap(([sha]) => (sha ? [sha] : []));
    await checkUnpushed(git, head, held, tracked);
    let sha = await commit(d, git, own, head);
    if (!sha) {
      // This run's delivery may have committed and then failed to push, or to open the pull request.
      const message = await git.run(["cat-file", "commit", head]);
      const ours = delivered(message, d.run);
      const open = links.some((link) => link.open);
      // A merged or closed one may have taken this work already, whatever commit it ended at.
      const spent = !open && links.length > 0;
      const done = there === head && (d.pullRequest !== undefined || open);
      // Or an earlier run's push went through and nothing ever opened for it, as a person starting again finds it.
      const unopened = links.length === 0 && there === head && delivered(message);
      if (!unopened && (!ours || spent || done))
        throw new PlanError(`nothing new on ${d.place.branch}`, said.NO_CHANGES);
      sha = head;
    }
    if (there === sha) return;
    goOn(d, "push");
    // The person may sign their pushes, which a remote can refuse; no other setting of theirs adds to this one.
    // Nor may theirs push only submodules, which reads as a success that sent nothing.
    const flags = ["--no-signed", "--no-recurse-submodules"];
    const pushed = await git.remote(["push", ...flags, url, `${sha}:${ref}`]);
    if (pushed.code !== 0) throw new PlanError(`could not push: ${pushed.stderr.trim()}`, said.PUSH_REJECTED);
    const after = await git.remote(["ls-remote", url, ref]);
    if (after.code !== 0 || after.stdout.split("\t")[0] !== sha)
      throw new PlanError(`the remote's ${ref} is not at ${sha} after the push: ${after.stderr}`, said.PUSH_REJECTED);
  } finally {
    git.remove();
  }
}

/** deliver commits, pushes and opens the pull request, and returns its link. It throws a PlanError when it cannot. */
export async function deliver(d: Delivery): Promise<string> {
  const { task, branch, repo: name, number } = d.place;
  // Only a task's own branch, never a default one.
  if (branch !== `wboard-${number}`)
    throw new PlanError(`not the branch of #${number}: ${branch}`, said.NOT_OWN_WORKTREE);
  const own = ownWorktree(d.place);
  const locator = `${task.split("/")[0]}/${name}`;
  const repo: RepoRef | undefined = await reading(d.changes.directory.resolve(locator), said.PULL_UNREAD);
  const remote = await reading(originUrl(own, "push"), said.NOT_OUR_REMOTE);
  const url = repo && d.changes.pushUrl(repo, remote);
  if (!repo || !url) throw new PlanError(`origin is not ${locator}`, said.NOT_OUR_REMOTE);
  const links = await reading(d.changes.findFrom(repo, branch), said.PULL_UNREAD);
  const open = links.find((link) => link.open);
  if (d.pullRequest !== undefined && (!open || pullIn(task, d.pullRequest) !== Number(open.id)))
    throw new PlanError(`${d.pullRequest} is not the open pull request of ${branch}`, said.WRONG_PULL);
  // A fetch URL that cannot be read is not trusted.
  const fetched = await originUrl(own, "fetch").catch(() => "");
  await push(d, own, { url, tracked: d.changes.pushUrl(repo, fetched) !== undefined }, links);
  if (open) return open.url;
  goOn(d, "pull request");
  const title = changeTitle(d.asked.title, `${d.agent}: work on ${task}`);
  const body = changeBody(d.asked.description, number, d.agent, d.run);
  return (await reading(d.changes.openFrom(repo, { branch, title, body }), said.PULL_FAILED)).url;
}
