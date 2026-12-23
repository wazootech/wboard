import type { ReadEvent } from "@/core/log/types.ts";
import type { RunRecord } from "@/core/run.ts";
import type { WaiverView } from "@/core/seal/revocation.ts";
import type { CardEvidence } from "@/core/seal/view.ts";
import {
  clearRecapture,
  evidenceForCard,
  handleRecapture,
  type RecaptureKv,
  refuseRecapture,
  stopSweeping,
  sweepable,
} from "@/worker/seal-recapture.ts";
import { LastingRefusal } from "@/worker/seal-refs.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import type { DelegationStore } from "@/worker/delegations.ts";
import type { Registry } from "@/worker/mailbox.ts";
import type { EventLog } from "@/worker/event-log.ts";
import { cardRepos } from "@/worker/card-repos.ts";
import { repositoryInRow } from "@/worker/repository-runs.ts";
import { cardRecord } from "@/core/verdict/card-record.ts";
import { verdictsAt } from "@/worker/verdict-route.ts";
import { handleRuns } from "@/worker/runs-route.ts";
import type { RunStore } from "@/worker/runs.ts";
import { latestSeal } from "@/worker/seal-run.ts";
import { SealEvents } from "@/worker/seal-events.ts";
import { SealStore } from "@/worker/seal-store.ts";
import type { SpendSql } from "@/worker/spend.ts";
import { INSIDE, ourWords } from "@/backend/our-words.ts";

/** SEALS_PATH is where the Worker reads and writes an org's checkpoint seals. It is never routed from outside. */
export const SEALS_PATH = "/internal/seals/";

/** openSeals makes an org's seal store, logging in the transaction of each write. */
export function openSeals(sql: SpendSql, log: EventLog): SealStore {
  return new SealStore(sql, new SealEvents(log));
}

const opened = new WeakMap<object, SealStore>();

/** handleSealsAt opens the org's seal store once per SQL storage, then answers the request. */
export function handleSealsAt(request: Request, storage: SealStorage, log: EventLog): Promise<Response> {
  return handleSeals(request, storeAt(storage.sql, log), log, storage.kv);
}

/** SealStorage is the part of the org's Durable Object storage the seals use: its SQL and its key-value store. */
export interface SealStorage {
  sql: SpendSql;
  kv: RecaptureKv;
}

/** runsAt answers `/internal/runs/`, with each card's evidence read from the org's seals (#313). */
export function runsAt(
  request: Request,
  store: RunStore,
  log: EventLog,
  delegations: DelegationStore,
  storage: SealStorage,
  waiverOf?: (run: RunRecord, seals: CheckpointSeal[]) => WaiverView | undefined,
): Promise<Response> {
  const verdicts = verdictsAt(storage.sql, log);
  const recordFor = (task: string, pullRequest: string, runExists: boolean) => {
    const record = verdicts.latest(task, pullRequest);
    return record && cardRecord(record, verdicts.provisional(record), runExists);
  };
  const evidence = sealEvidence(storage, log);
  const waived = (run: RunRecord) => {
    const read = evidence(run);
    const waiver = read && waiverOf?.(run, storeAt(storage.sql, log).forRun(run.id));
    return waiver ? { ...read, waiver } : read;
  };
  return handleRuns(request, store, log, delegations, waived, recordFor, cardRepos(storage.sql));
}

function storeAt(sql: SpendSql, log: EventLog): SealStore {
  const store = opened.get(sql) ?? openSeals(sql, log);
  opened.set(sql, store);
  return store;
}

/** sealEvidence reads a run's evidence from the org's seals, for the cards and run lines. */
export function sealEvidence(storage: SealStorage, log: EventLog): (run: RunRecord) => CardEvidence | undefined {
  return (run) => evidenceForCard(storeAt(storage.sql, log), run, Date.now(), storage.kv);
}

/** registryOf is what identifying a caller reads, with each run's evidence read from the org's seals. */
export function registryOf(
  hub: { held(): Registry["held"] },
  runs: RunStore,
  delegations: { run: Registry["delegation"] },
  storage: SealStorage,
  log: EventLog,
): Registry {
  return {
    held: hub.held(),
    live: runs.live(),
    delegation: delegations.run,
    repoOf: (id) => repositoryInRow(storage.sql, id),
    evidence: sealEvidence(storage, log),
  };
}

const json = (status: number, body: unknown) => Response.json(body, { status });

// A refusal no retry can change ends the person's request, so later sweeps don't meet it again.
function captured(store: SealStore, seal: CheckpointSeal, force: boolean, kv?: RecaptureKv): CheckpointSeal {
  try {
    return store.capture(seal, force);
  } catch (error) {
    if (kv && error instanceof LastingRefusal)
      if (force) refuseRecapture(store, kv, seal.runId, error.message);
      else stopSweeping(kv, seal.runId);
    throw error;
  }
}

/** sealEvents reads the log page by page, keeping only checkpoint events, without their sensitive fields. */
export function sealEvents(log: EventLog): ReadEvent[] {
  const out: ReadEvent[] = [];
  let after = 0;
  for (let page = log.range(after, 1000); page.length; page = log.range(after, 1000)) {
    after = page.at(-1)?.seq ?? after;
    for (const event of page) if (String(event.kind).startsWith("checkpoint_")) out.push({ ...event, sensitive: null });
  }
  return out;
}

/**
 * handleSeals answers `/internal/seals/`:
 *
 * - `GET ?run=<id>` lists a run's seals, oldest first; `GET <id>?superseded-by` reads the seal that replaced one.
 * - `GET ?since` reads when seals began; `GET ?unsettled=<adapter>&from=<ms>` lists ended write runs still to seal.
 * - `GET ?rebuild` returns every run's settlement rebuilt from the log and the table alone.
 * - `POST` with a seal stores it (a repeat that learns nothing returns the latest seal).
 *
 * A refusal is a 409 with its reason.
 */
export async function handleSeals(
  request: Request,
  store: SealStore,
  log: EventLog,
  kv?: RecaptureKv,
): Promise<Response> {
  const url = new URL(request.url);
  try {
    const id = decodeURIComponent(url.pathname.slice(SEALS_PATH.length));
    const recapture = kv && (await handleRecapture(request, store, kv, id));
    if (recapture) return recapture;
    if (request.method === "GET" && id === "") {
      const run = url.searchParams.get("run");
      if (run) return json(200, store.forRun(run));
      if (url.searchParams.has("since")) return json(200, { since: store.since() });
      const adapter = url.searchParams.get("unsettled");
      const from = Number(url.searchParams.get("from") ?? 0);
      if (adapter) return json(200, sweepable(kv, store.unsettled(adapter, from)));
      if (url.searchParams.has("rebuild")) return json(200, store.rebuild(sealEvents(log)));
      return json(400, { error: "name a run or ask for rebuild" });
    }
    if (request.method === "GET") return json(200, store.supersededBy(id) ?? null);
    if (request.method === "POST" && id === "") {
      const seal = (await request.json()) as CheckpointSeal;
      const before = latestSeal(store.forRun(seal.runId))?.id;
      const stored = captured(store, seal, url.searchParams.has("force"), kv);
      // The request is spent only once a new seal is stored; otherwise it waits for a later sweep.
      if (kv && stored.id !== before) clearRecapture(kv, seal.runId);
      return json(200, stored);
    }
    return json(405, { error: "method not allowed" });
  } catch (error) {
    return json(409, {
      error: ourWords(error, INSIDE),
    });
  }
}
