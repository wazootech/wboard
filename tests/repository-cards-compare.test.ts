import { describe, expect, test } from "bun:test";
import type { CardReview } from "@/backend/review-policy/card.ts";
import { buildBoard } from "@/core/board.ts";
import type { RunRecord } from "@/core/run.ts";
import type { CardEvidence } from "@/core/seal/view.ts";
import { groupByTask, type SessionSpend, type TaskSpend } from "@/core/spend.ts";
import type { Task } from "@/core/task.ts";
import { offBoard } from "@/hosted/off-board.ts";
import { cardKeys } from "@/worker/card-key.ts";
import { spendOnCards } from "@/worker/card-spend.ts";
import { handleRuns } from "@/worker/runs-route.ts";
import { RunStore } from "@/worker/runs.ts";
import { APP, WEB, world } from "./fixtures/card-world.ts";

const ITEMS = [APP, WEB, "acme/new#7"];
const PULL = "https://github.com/acme/app/pull/9";

/** random is a repeatable source of choices. */
function random(seed: number) {
  let state = seed;
  const next = () => (state = (state * 48_271) % 2_147_483_647);
  return <T>(...of: T[]): T => of[next() % of.length]!;
}

const reviewRun = (pick: ReturnType<typeof random>): Partial<RunRecord> => {
  const review = { writer: "ws_w", round: 1, pullRequest: PULL, head: "a" };
  const outcome = pick("merge", "human", "iterate");
  const action = { stage: "done", outcome, reason: outcome, verdictId: "vd_0" } as const;
  return pick<Partial<RunRecord>>(
    { state: "running", review },
    { state: "failed", review },
    { state: "completed", review: { ...review, verdict: "request_changes" as never, action: action as never } },
    { state: "completed" },
  );
};

/** history is a random run of renames, reuses, sightings and sessions. */
function history(seed: number, rows: boolean) {
  const w = world();
  const pick = random(seed);
  const repos = [w.one, w.see("2", "acme/web", 10)];
  const sessions: SessionSpend[] = [];
  const start = Date.now() - 1000;
  for (let step = 0; step < 14; step++) {
    const id = pick("1", "2", "3");
    const name = pick("acme/app", "acme/Web", "acme/new");
    if (pick(true, false)) w.see(id, name, 20 + step);
    const task = pick(...ITEMS);
    const repo = rows ? pick(repos[0], repos[1], undefined) : undefined;
    w.run(`ws_${step}`, { ...reviewRun(pick), task, startedAt: start + pick(step, 500 - step) }, repo);
    sessions.push({ ...w.spend(`ws_${step}`), task, startedAt: start + step });
  }
  const shown = ITEMS.filter(() => pick(true, true, false));
  return { ...w, sessions, shown };
}

const evidence = (run: RunRecord) => ({ runId: run.id }) as CardEvidence;

/** main is what the board read before cards followed a repository. */
function main(runs: readonly RunRecord[], sessions: SessionSpend[]) {
  const latest = new Map<string, RunRecord>();
  for (const run of runs)
    if (!latest.has(run.task) || run.startedAt > latest.get(run.task)!.startedAt) latest.set(run.task, run);
  return {
    evidence: Object.fromEntries([...latest].map(([task, run]) => [task, evidence(run)])),
    spend: Object.fromEntries(groupByTask(sessions)),
  };
}

async function ours(h: ReturnType<typeof history>) {
  const store = new RunStore(h.sql);
  const get = async <T>(query: string) => {
    const request = new Request(`https://p/internal/runs/?${query}`);
    const answer = await handleRuns(request, store, undefined, undefined, evidence, undefined, cardKeys(h.sql));
    return (await answer.json()) as { data: Record<string, T>; moved: { task: string; on?: string; value: T }[] };
  };
  return {
    reviews: await get<CardReview>("reviews"),
    evidence: await get<CardEvidence>("evidence"),
    spend: spendOnCards(h.sql, h.sessions),
  };
}

const task = (id: string): Task => ({
  id,
  kind: "issue",
  repo: id.split("#")[0]!,
  number: 7,
  title: "t",
  url: "https://github.com/x/y/issues/7",
  state: "open",
  assignees: [],
  labels: [],
  updatedAt: "2026-01-01",
});

const SEEDS = Array.from({ length: 300 }, (_, i) => i + 1);

describe("against the board before (#250)", () => {
  test("everything it showed is still on a card or in the list off the board", async () => {
    let listed = 0;
    for (const seed of SEEDS) {
      const h = history(seed, true);
      const stored = new RunStore(h.sql);
      const before = { ...main(stored.writers(), h.sessions), reviews: stored.reviews() };
      const after = await ours(h);
      const reads = {
        spend: after.spend,
        reviews: { data: new Map(Object.entries(after.reviews.data)), moved: after.reviews.moved },
        evidence: after.evidence,
      };
      const columns = buildBoard(h.shown.map(task), new Map(), new Map(), new Map(), new Map());
      const off = offBoard(reads, columns, undefined);
      listed += off.length;
      const cards = <T>(data: Record<string, T>) => h.shown.flatMap((id) => (data[id] ? [data[id]] : []));
      const sessionsIn = (all: (TaskSpend | undefined)[]) =>
        all.flatMap((t) => t?.sessions.map((s) => s.session) ?? []);
      const seen = {
        reviews: [...cards(after.reviews.data), ...off.map((o) => o.review)].map((r) => r?.runId),
        evidence: [...cards(after.evidence.data), ...off.map((o) => o.evidence)].map((e) => e?.runId),
        spend: sessionsIn([...cards(after.spend.data), ...off.map((o) => o.spend)]),
      };
      for (const id of h.shown) {
        const review = before.reviews[id];
        if (review) expect([seed, seen.reviews]).toEqual([seed, expect.arrayContaining([review.runId])]);
        const held = before.evidence[id];
        if (held) expect([seed, seen.evidence]).toEqual([seed, expect.arrayContaining([held.runId])]);
        const spent = sessionsIn([before.spend[id]]);
        expect([seed, seen.spend]).toEqual([seed, expect.arrayContaining(spent)]);
      }
    }
    // The histories do move records, so the check above has something to find.
    expect(listed).toBeGreaterThan(50);
  });

  test("with an empty registry it reads the same, and nothing moves", async () => {
    for (const seed of SEEDS.slice(0, 50)) {
      const h = history(seed, false);
      const stored = new RunStore(h.sql);
      const after = await ours(h);
      expect(after.reviews.data).toEqual(stored.reviews());
      const writers = main(stored.writers(), h.sessions);
      expect(after.evidence.data).toEqual(writers.evidence);
      expect(after.spend.data).toEqual(writers.spend);
      expect([after.reviews.moved, after.evidence.moved, after.spend.moved]).toEqual([[], [], []]);
    }
  });
});

test("reading by card takes the same few queries for any number of runs", () => {
  const count = (runs: number, rows: boolean) => {
    const w = world();
    const sessions = [];
    for (let i = 0; i < runs; i++) {
      w.run(`ws_${i}`, {}, rows ? w.one : undefined);
      sessions.push(w.spend(`ws_${i}`));
    }
    let queries = 0;
    const sql = {
      exec: (query: string, ...values: (string | number | null)[]) => (queries++, w.sql.exec(query, ...values)),
    };
    const cards = cardKeys(sql as typeof w.sql);
    for (let i = 0; i < runs; i++) cards.key(`ws_${i}`, APP);
    const byKey = queries;
    spendOnCards(sql as typeof w.sql, sessions);
    return [byKey, queries - byKey];
  };
  expect(count(40, true)).toEqual(count(2, true));
  expect(count(40, true)).toEqual([3, 5]);
  expect(count(40, false)).toEqual([2, 2]);
});
