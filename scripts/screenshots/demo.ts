// A made-up board for the README screenshots. Every repository, login, and title here is invented; never put real
// tasks or people in this repository.
import { buildBoard, type Column, type Holder } from "@/core/board.ts";
import { startTerms } from "@/core/delegation/start-terms.ts";
import { groupByTask, type SessionSpend } from "@/core/spend.ts";
import type { Pull, Task } from "@/core/task.ts";
import type { RunnerInfo } from "@/presence/runners.ts";

const MINUTE = 60_000;

const task = (repo: string, number: number, title: string, over: Partial<Task> = {}): Task => ({
  id: `${repo}#${number}`,
  kind: "issue",
  repo,
  number,
  title,
  url: `https://github.com/${repo}/issues/${number}`,
  state: "open",
  assignees: [],
  labels: [],
  updatedAt: "2026-01-01T00:00:00Z",
  ...over,
});

const pull = (repo: string, number: number, over: Partial<Pull> = {}): Pull => ({
  number,
  url: `https://github.com/${repo}/pull/${number}`,
  state: "open",
  draft: false,
  ...over,
});

const API = "example/garden-api";
const WEB = "example/garden-web";

/** spent is one made-up session's spend, ended half an hour ago unless `over` says otherwise. */
const spent = (now: number, task: string, cents: number, over: Partial<SessionSpend>): SessionSpend => ({
  session: "s",
  task,
  userId: 1,
  login: "river",
  payer: "org",
  model: "claude-sonnet-5-5",
  harness: "claude-managed",
  inputTokens: 90_000,
  outputTokens: 12_000,
  cacheReadTokens: 400_000,
  cacheWriteTokens: 30_000,
  activeSeconds: 1500,
  cents,
  startedAt: now - 60 * MINUTE,
  endedAt: now - 30 * MINUTE,
  ...over,
});

/** demoBoard returns a board with cards in every open column and three holders, one of them gone quiet. */
export function demoBoard(now: number): Column[] {
  const tasks = [
    task(API, 12, "Add rate limits to the upload route", { priority: "P1" }),
    task(WEB, 31, "Dark mode for the settings page", { priority: "P2" }),
    task(API, 14, "Retry webhooks with backoff", { priority: "P2" }),
    task(WEB, 28, "Move the settings page to the new form components", { priority: "P1" }),
    task(API, 9, "Fix the --json output for empty lists", { priority: "P2" }),
    task(WEB, 25, "Lazy-load the image gallery", { pull: pull(WEB, 40, { checks: "pending" }) }),
    task(API, 7, "Upgrade the database driver", { priority: "P0", pull: pull(API, 44, { checks: "failure" }) }),
    task(WEB, 22, "Keyboard shortcuts for the editor", { pull: pull(WEB, 39, { checks: "success" }) }),
    task(API, 5, "Draft the backup runbook", { pull: pull(API, 41, { draft: true }) }),
  ];
  const holder = (login: string, activity: Holder["activity"], over: Partial<Holder> = {}): Holder => ({
    login,
    harness: "claude",
    activity,
    seenAt: now - MINUTE,
    stale: false,
    ...over,
  });
  const holders = new Map<string, Holder>([
    [`${WEB}#28`, holder("river", "coding", { agent: "claude", note: "updating the profile form" })],
    [`${API}#9`, holder("sam", "claimed", { harness: "codex", agent: "codex" })],
    [`${API}#14`, holder("alex", "coding", { stale: true, seenAt: now - 6 * MINUTE, note: "writing the retry loop" })],
  ]);
  const spend = groupByTask([
    spent(now, `${WEB}#28`, 84, { session: "s1", endedAt: undefined }),
    spent(now, `${API}#7`, 212, { session: "s2" }),
    spent(now, `${API}#7`, 98, { session: "s3", model: "claude-opus-5-5", login: "sam", payer: "personal" }),
  ]);
  return buildBoard(tasks, holders, spend);
}

/** demoTerms answers a terms request with made-up terms, so the cloud cards show their line. */
export async function demoTerms({ task }: { task: string }) {
  const result = startTerms({
    task,
    model: "claude-sonnet-5-5",
    models: ["claude-sonnet-5-5"],
    payer: "org",
    budgetCents: 300,
    profile: "prof_demo",
    definition: { definitionHash: "3fa9c2".padEnd(64, "0"), envelopeHash: "7be41d".padEnd(64, "0"), sourceHashes: [] },
    now: Date.now(),
  });
  return result.ok ? result.view : { fix: "the demo board shows no terms" };
}

/** DEMO_RUNNERS is one host, so the Start control shows. */
export const DEMO_RUNNERS: RunnerInfo[] = [
  { id: "cloud", login: "demo", machine: "cloud", harnesses: ["claude-sonnet-5-5"] },
  { id: "runner-1", login: "river", machine: "studio", harnesses: ["claude", "codex"] },
];
