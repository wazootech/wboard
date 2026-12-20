import { mock } from "bun:test";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import type { RunRecord } from "@/core/run.ts";
import { TransientError } from "@/core/scm/transient.ts";
import type { ScopeSource } from "@/core/seal/source.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import { EventLog } from "@/worker/event-log.ts";
import type { Internal } from "@/worker/internal.ts";
import { saveRun } from "@/worker/run-tables.ts";
import { SealEvents } from "@/worker/seal-events.ts";
import { SealStore } from "@/worker/seal-store.ts";
import { NOW } from "./event-draft.ts";
import { FakeAdapter } from "./fake-adapter.ts";
import { memorySql } from "./memory-sql.ts";
import { session } from "./run-world.ts";
import { comparison, fakeSource, file } from "./seal-source.ts";
import { MODIFY } from "./verdict-diffs.ts";

/** gh is the GitHub the seal tests read: swap `source` to change what a capture sees. */
export const gh: { source: ScopeSource } = { source: fakeSource({}) };
mock.module("@/github/compare.ts", () => ({ githubSource: () => gh.source }));

/** good is a source whose branch pushed one modified file. */
export const good = () => fakeSource({ cmp: comparison(MODIFY, [file("src/a.ts")]) });

/** down is a source that GitHub fails to answer. */
export const down = () =>
  fakeSource({
    branchHead: async () => {
      throw new TransientError("503");
    },
  });

/** sealWorld is an org's seal store and runs on one database, an Internal over them, and sync deps. */
export function sealWorld(over: { review?: boolean } = {}) {
  const sql = memorySql();
  const clock = { at: NOW + 1000 };
  const log = new EventLog(
    sql,
    () => "acme",
    () => clock.at,
  );
  const store = new SealStore(sql, new SealEvents(log), () => NOW);
  const fail = { seal: false };
  /** calls records the order of effects, and tokens the repository each token was asked for. */
  const calls: string[] = [];
  const tokens: string[] = [];
  const internal = {
    org: "acme",
    seal: async (seal) => {
      calls.push("seal");
      if (fail.seal) throw new Error("storage down");
      return store.capture(seal);
    },
    sealsFor: async (id) => store.forRun(id),
    sealsSince: async () => store.since(),
    unsettled: async (adapter, from) => store.unsettled(adapter, from),
  } as Internal;
  const reader = async (repo: string) => {
    tokens.push(repo);
    return { fetch, token: "t" };
  };
  const review = { reader } as unknown as ReviewSettings;
  const deps: SyncDeps = {
    adapter: new FakeAdapter(),
    internal,
    now: () => clock.at,
    ...(over.review === false ? {} : { review }),
  };
  /** put stores an ended run. */
  const put = (id: string, run: Partial<RunRecord> = {}): RunRecord => {
    const record = session({
      id,
      intentKey: `intent-${id}`,
      adapter: deps.adapter.id,
      state: "completed",
      endedBy: "adapter",
      endedAt: NOW + 500,
      ...run,
    });
    saveRun(sql, record, true);
    return record;
  };
  return { sql, store, deps, put, clock, fail, log, calls, tokens };
}
