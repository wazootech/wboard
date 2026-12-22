import { describe, expect, test } from "bun:test";
import { type CardReview, reviewsByTask } from "@/backend/review-policy/card.ts";
import { buildBoard, type Column } from "@/core/board.ts";
import type { RunRecord } from "@/core/run.ts";
import { groupByTask, type SessionSpend, type TaskSpend } from "@/core/spend.ts";
import { placeReads } from "@/hosted/card-place.ts";
import { type OffBoard, offBoard } from "@/hosted/off-board.ts";
import { cardRepos } from "@/worker/card-repos.ts";
import { spendParts } from "@/worker/card-spend.ts";
import { RunStore } from "@/worker/runs.ts";
import { APP, evidenceOf, item, reads, WEB, world } from "./fixtures/card-world.ts";
import { waiverPage } from "./fixtures/waiver-card.ts";

const ITEMS = [APP, WEB, "acme/new#7"];
/** pullOf is the pull request of a work item's repository. */
const pullOf = (task: string) => `https://github.com/${task.split("#")[0]}/pull/9`;

/** random is a repeatable source of choices. */
function random(seed: number) {
  let state = seed * 7919 + 1;
  const next = () => (state = (state * 48_271) % 2_147_483_647);
  return <T>(...of: T[]): T => of[next() % of.length]!;
}

/** reviewRun is a reviewer, fixer or writer. Its round is the step, so that a drawn line says which run it is. */
const reviewRun = (pick: ReturnType<typeof random>, step: number, task: string): Partial<RunRecord> => {
  const PULL = pullOf(task);
  const review = { writer: pick("ws_w", "ws_none"), round: step, pullRequest: PULL, head: "a" };
  const outcome = pick("merge", "human", "iterate");
  const action = { stage: "done", outcome, reason: outcome, verdictId: "vd_0" } as never;
  const fixes = { reviewer: "ws_r", round: step, pullRequest: PULL } as never;
  return pick<Partial<RunRecord>>(
    { state: "running", review },
    { state: "failed", review },
    { state: "completed", review: { ...review, verdict: "request_changes" as never, action } },
    { state: "completed" },
    { state: "running", fixes },
    { state: "failed", fixes },
  );
};

/** history is a random run of renames, reuses and sessions, and a board whose cards say which repository they are. */
function history(seed: number, rows: boolean, ids: (string | undefined)[]) {
  const w = world();
  const pick = random(seed);
  const repos = [w.one, w.see("2", "acme/web", 10)];
  const sessions: SessionSpend[] = [];
  const of = new Map<string, string>();
  const start = Date.now() - 1000;
  for (let step = 0; step < 12; step++) {
    if (pick(true, false)) w.see(pick("1", "2"), pick("acme/app", "acme/Web", "acme/new"), 20 + step);
    const task = pick(...ITEMS);
    const repo = rows ? pick(0, 1, undefined) : undefined;
    const run = { ...reviewRun(pick, step, task), task, startedAt: start + pick(step, 500 - step) };
    w.run(`ws_${step}`, run, repo === undefined ? undefined : repos[repo]);
    if (repo !== undefined) of.set(`ws_${step}`, String(repo + 1));
    sessions.push({ ...w.spend(`ws_${step}`), task, startedAt: start + step });
  }
  const head = pick("a", "b");
  const pull = (id: string) => ({ number: 9, url: pullOf(id), state: "open" as const, draft: false, head });
  const tasks = ITEMS.filter(() => pick(true, true, false)).map((id) => item(id, pick(...ids), "open", pull(id)));
  return { ...w, sessions, tasks, of };
}

/** before is what the board showed before cards followed a repository. */
function before(h: ReturnType<typeof history>) {
  const store = new RunStore(h.sql);
  const latest = new Map<string, RunRecord>();
  for (const run of store.writers())
    if (!latest.has(run.task) || run.startedAt > latest.get(run.task)!.startedAt) latest.set(run.task, run);
  return {
    reviews: new Map(Object.entries(reviewsByTask(store.reviewRuns()))),
    evidence: new Map([...latest].map(([task, run]) => [task, evidenceOf(run)])),
    spend: groupByTask(h.sessions),
  };
}

/** drawn is every line and button the page draws, apart from the spend totals, which add up what moved. */
function drawn(columns: Column[], off: OffBoard[]): Set<string> {
  const page = waiverPage(() => Response.json({}), "/signout", true);
  page.render(columns, true, off);
  const cards = [page.board, page.section].flatMap((root) => root.querySelectorAll(".card"));
  return new Set(
    cards.flatMap((card) => [
      ...card.children.flatMap((c) =>
        typeof c === "string" || c.className === "meta spend" ? [] : [c.textContent.trim()],
      ),
      ...card.querySelectorAll("button").map((b) => `button ${b.textContent}`),
    ]),
  );
}

/** said is what a person reads of a review, whichever run of a card's it came with. */
const said = (review?: Partial<CardReview>) => review && JSON.stringify([review.runId, review.status, review.round]);
const lines = (all: (TaskSpend | undefined)[]) => all.flatMap((t) => t?.sessions.map((s) => s.session) ?? []);

const SEEDS = Array.from({ length: 150 }, (_, i) => i + 1);

describe("against the board before (#250)", () => {
  test("everything it showed is still seen, and a card gains only its own repository's", async () => {
    let moved = 0;
    let listed = 0;
    for (const seed of SEEDS) {
      const h = history(seed, true, ["1", "2", "3", undefined]);
      const main = before(h);
      const columns = buildBoard(h.tasks);
      const placed = placeReads(await reads(h, h.sessions), columns);
      const off = offBoard(placed, columns, undefined);
      listed += off.length;
      const cards = <T>(data: ReadonlyMap<string, T>) => h.tasks.flatMap(({ id }) => data.get(id) ?? []);
      const reviews = [...cards(placed.reviews.data), ...placed.reviews.displaced.map((d) => d.value)];
      const seen = {
        reviews: reviews.map(said),
        overrides: reviews.map((r) => r.override),
        evidence: [...cards(placed.evidence.data), ...off.flatMap((o) => o.evidence ?? [])].map((e) => e.runId),
        spend: lines(cards(placed.spend)),
      };
      const page = drawn(buildBoard(h.tasks, undefined, placed.spend, placed.reviews.data, placed.evidence.data), off);
      const was = drawn(buildBoard(h.tasks, undefined, main.spend, main.reviews, main.evidence), []);
      expect([seed, [...was].filter((line) => !page.has(line))]).toEqual([seed, []]);
      // A record a card or the list shows that main did not show under that item is one the board's ID proves for it.
      for (const { id, repoId } of h.tasks) {
        const gained = <T extends { runId?: string; round?: number }>(now: (T | undefined)[], old?: T) =>
          now.filter((r) => r && JSON.stringify(r) !== JSON.stringify(old));
        const under = <T>(data: ReadonlyMap<string, T>, list: { task: string; value: T }[]) => [
          data.get(id),
          ...list.filter((d) => d.task === id).map((d) => d.value),
        ];
        const runs = [
          ...gained(under(placed.reviews.data, placed.reviews.displaced), main.reviews.get(id)).map(
            (r) => r!.runId ?? `ws_${r!.round}`,
          ),
          ...gained(under(placed.evidence.data, placed.evidence.displaced), main.evidence.get(id)).map((e) => e!.runId),
        ];
        for (const run of runs) expect([seed, id, h.of.get(run)]).toEqual([seed, id, repoId!]);
        const review = main.reviews.get(id);
        const wanted = [seed, id, said(review)];
        if (review) expect([seed, id, seen.reviews.find((s) => s === said(review))]).toEqual(wanted);
        if (review?.override) expect([seed, seen.overrides]).toEqual([seed, expect.arrayContaining([review.override])]);
        const held = main.evidence.get(id);
        if (held) expect([seed, seen.evidence]).toEqual([seed, expect.arrayContaining([held.runId])]);
        expect([seed, seen.spend]).toEqual([seed, expect.arrayContaining(lines([main.spend.get(id)]))]);
        // What the card of another name gained is from a run of the repository this board says the card is of.
        for (const session of lines([placed.spend.get(id)])) {
          if (lines([main.spend.get(id)]).includes(session)) continue;
          moved++;
          expect([seed, h.of.get(session.replace("sesn_", ""))]).toEqual([seed, repoId!]);
        }
      }
    }
    // The histories do move and displace records, so the checks above have something to find.
    expect([moved > 40, listed > 10]).toEqual([true, true]);
  }, 60_000);

  test.each([
    ["an empty registry", false, ["1", "2"]],
    ["cards of no run's repository", true, ["3", undefined]],
  ])("with %s it is the same", async (_, rows, ids) => {
    for (const seed of SEEDS.slice(0, 40)) {
      const h = history(seed, rows, ids);
      const placed = placeReads(await reads(h, h.sessions), buildBoard(h.tasks));
      const main = before(h);
      expect(placed.reviews.data).toEqual(main.reviews);
      expect(placed.evidence.data).toEqual(main.evidence);
      expect(placed.spend).toEqual(main.spend);
      expect([placed.reviews.displaced, placed.evidence.displaced]).toEqual([[], []]);
    }
  });
});

test("reading by repository takes the same few queries for any number of runs", () => {
  const count = (runs: number, rows: boolean) => {
    const w = world();
    const sessions = [];
    for (let i = 0; i < runs; i++) {
      w.run(`ws_${i}`, {}, rows ? w.one : undefined);
      sessions.push(w.spend(`ws_${i}`));
    }
    let queries = 0;
    const exec = (query: string, ...values: (string | number | null)[]) => (queries++, w.sql.exec(query, ...values));
    const sql = { exec } as typeof w.sql;
    const repos = cardRepos(sql);
    for (let i = 0; i < runs; i++) repos(`ws_${i}`);
    const byRun = queries;
    spendParts(sql, sessions);
    return [byRun, queries - byRun];
  };
  expect(count(40, true)).toEqual(count(2, true));
  expect(count(40, true)).toEqual([2, 4]);
  expect(count(40, false)).toEqual([2, 2]);
});
