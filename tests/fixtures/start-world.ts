import { signingKey } from "@/core/delegation/sign.ts";
import type { CloudDeps } from "@/hosted/cloud-start.ts";
import type { Session } from "@/hosted/session.ts";
import type { PresenceClient } from "@/presence/client.ts";
import type { PresenceInput } from "@/presence/types.ts";
import { DelegationEvents } from "@/worker/delegation-events.ts";
import { guardFor } from "@/worker/delegation-guard.ts";
import { DelegationStore } from "@/worker/delegations.ts";
import { EventLog } from "@/worker/event-log.ts";
import type { Internal } from "@/worker/internal.ts";
import { reserveStart } from "@/worker/reserve.ts";
import { RunEvents } from "@/worker/run-events.ts";
import { RunStore } from "@/worker/runs.ts";
import { type StartGrantDeps, startGrant } from "@/worker/start-grant.ts";
import { ADA } from "./delegation-fixture.ts";
import { FakeAdapter } from "./fake-adapter.ts";
import { memorySql } from "./memory-sql.ts";

/** startWorld is a cloud Start over real stores: nothing injects a delegation, so Start must grant its own. */
export function startWorld() {
  const now = { at: 1_000_000 };
  const sql = memorySql();
  const log = new EventLog(
    sql,
    () => "acme",
    () => now.at,
  );
  const key = signingKey("start-secret");
  const delegations = new DelegationStore(sql, new DelegationEvents(log), key, () => now.at);
  const runs = new RunEvents(
    log,
    () => ADA,
    (id) => store.byNativeId(id),
  );
  const store = new RunStore(
    sql,
    () => now.at,
    runs,
    guardFor(() => delegations),
  );
  const kvMap = new Map<string, unknown>();
  const kv = {
    get: <T>(name: string) => kvMap.get(name) as T | undefined,
    put: <T>(name: string, value: T) => void kvMap.set(name, value),
    delete: (name: string) => kvMap.delete(name),
  };
  const grants: StartGrantDeps = { delegations, sessions: store, key, org: "acme", kv, now: () => now.at };
  const parts: Pick<Internal, "start" | "reserve" | "update" | "recordSpend" | "lease"> = {
    start: async (request) => startGrant(grants, request),
    reserve: async (record) => reserveStart(store, record),
    update: async (id, change) => store.update(id, change),
    recordSpend: async () => {},
    lease: async () => true,
  };
  const internal = parts as Internal;
  const presence = { put: async (input: PresenceInput) => input, release: async () => {} } as unknown as PresenceClient;
  const session: Session = { login: "ada", userId: 42, csrf: "c", accessToken: "gh", expiresAt: now.at + 1 };
  const models = async () => ({ models: [{ id: "claude-sonnet-5-5", name: "Sonnet" }] });
  const deps: CloudDeps = { session, adapter: new FakeAdapter(), internal, presence, models, now: () => now.at };
  return { deps, store, delegations, log, grants, now, runs, sql };
}
