import type { CardReview } from "@/backend/review-policy/card.ts";
import type { RunRecord } from "@/core/run.ts";
import type { CardEvidence } from "@/core/seal/view.ts";
import type { Task } from "@/core/task.ts";
import { cardRepos } from "@/worker/card-repos.ts";
import type { RecordFor } from "@/worker/card-shown.ts";
import { spendParts } from "@/worker/card-spend.ts";
import type { Placed } from "@/worker/placed.ts";
import { handleRuns } from "@/worker/runs-route.ts";
import { RunStore } from "@/worker/runs.ts";
import { GITHUB } from "@/core/scm/github.ts";
import type { SessionSpend } from "@/core/spend.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import { createRunTables, saveRun } from "@/worker/run-tables.ts";
import { memorySql } from "./memory-sql.ts";
import { session } from "./run-world.ts";

export const APP = "acme/app#7";
export const WEB = "acme/web#7";

/** world has repository 1's run under `acme/app`; `renamed` sees it as `acme/Web`, and `reused` gives the name away. */
export function world() {
  const sql = memorySql();
  createRunTables(sql);
  const repos = new RepositoryRegistry(sql, () => 1000);
  const see = (id: string, name: string, readAt: number) =>
    repos.record({ provider: GITHUB, id, name, askedName: name, readAt, providerCreatedAt: 1 }).repo;
  const one = see("1", "acme/app", 10);
  const run = (id: string, over: Partial<RunRecord> = {}, repo?: typeof one) => {
    const record = session({ id, intentKey: id, task: APP, nativeId: `sesn_${id}`, startedAt: Date.now(), ...over });
    saveRun(sql, record, true, repo);
    return record;
  };
  const renamed = () => see("1", "acme/Web", 20);
  const reused = () => see("2", "acme/app", 30);
  const spend = (runId: string): SessionSpend =>
    ({ session: `sesn_${runId}`, task: APP, cents: 5, startedAt: Date.now() }) as SessionSpend;
  return { sql, one, run, see, renamed, reused, spend };
}

/** item is a task as the board reads it from GitHub, with its repository's ID there. */
export const item = (id: string, repoId?: string, state: Task["state"] = "open", pull?: Task["pull"]): Task => ({
  id,
  kind: "issue",
  repo: id.split("#")[0]!,
  number: Number(id.split("#")[1]),
  title: "t",
  url: "https://github.com/x/y/issues/7",
  state,
  assignees: [],
  labels: [],
  updatedAt: "2026-01-01",
  ...(repoId && { repoId }),
  ...(pull && { pull }),
});

/** evidenceOf is a run's evidence in one of the states a card draws differently, naming the run where it can. */
export function evidenceOf(run: RunRecord): CardEvidence {
  const states = [
    { state: "settlement_failed", unsettled: [run.id] },
    { state: "evidence_settled", endRef: "a" },
    { state: "evidence_settled", endRef: "b" },
    { state: "evidence_pending", partial: true },
  ];
  const kind = states[Number(run.id.replace(/\D/g, "")) % states.length];
  return { runId: run.id, unsettled: [], ready: [], ...kind } as unknown as CardEvidence;
}

/** reads are the three card reads as the Worker answers them. */
export async function reads(w: ReturnType<typeof world>, sessions: SessionSpend[] = [], recordFor?: RecordFor) {
  const store = new RunStore(w.sql);
  const get = async <T>(query: string) => {
    const request = new Request(`https://p/internal/runs/?${query}`);
    const answer = await handleRuns(request, store, undefined, undefined, evidenceOf, recordFor, cardRepos(w.sql));
    const body = (await answer.json()) as Placed<T>;
    return { ...body, data: new Map(Object.entries(body.data)) };
  };
  const spend = spendParts(w.sql, sessions);
  return {
    spend: { ...spend, data: new Map(Object.entries(spend.data)) },
    reviews: await get<CardReview>("reviews"),
    evidence: await get<CardEvidence>("evidence"),
  };
}
