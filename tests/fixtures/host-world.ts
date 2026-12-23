import { HOST_ADAPTER, hostAdapter } from "@/backend/host-adapter.ts";
import type { DelegationId } from "@/core/delegation/types.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import { type TestSettings, testSettings } from "./review-settings.ts";
import { parseConfig } from "@/config/parse.ts";
import type { RunRecord } from "@/core/run.ts";
import type { SessionSpend } from "@/core/spend.ts";
import type { FindingsStore } from "@/host/findings.ts";
import type { Running } from "@/host/headless.ts";
import { handleRun, stopRun, type RunDeps } from "@/host/run.ts";
import type { HostStartDeps } from "@/hosted/host-start.ts";
import type { Session } from "@/hosted/session.ts";
import type { PresenceClient } from "@/presence/client.ts";
import { parseRun, type HostStatus, type RunMessage } from "@/presence/run-wire.ts";
import type { PresenceInput, PresenceRecord } from "@/presence/types.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import type { HubSocket, SocketTag } from "@/worker/hub.ts";
import { hostLinkFor } from "@/worker/host-link.ts";
import { HostRuns } from "@/worker/host-runs.ts";
import { handleHostRuns, hostSocketMessage, sendUnstarted } from "@/worker/host-runs-route.ts";
import { hostReview } from "@/worker/host-sync.ts";
import type { Internal } from "@/worker/internal.ts";
import { reserveStart } from "@/worker/reserve.ts";
import { RunStore } from "@/worker/runs.ts";
import { EventLog } from "@/worker/event-log.ts";
import { openVerdicts } from "@/worker/verdict-route.ts";
import { githubSource } from "@/github/review-source.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import { fakeGitHub, HEAD_SHA } from "./fake-github.ts";
import { memoryKv } from "./memory-kv.ts";
import { identityOf } from "./review-acting.ts";
import { memorySql, SEEDED } from "./memory-sql.ts";
import { scope, seal } from "./seal-fixtures.ts";

/** TASK and PR are the task and pull request the host world works on, as fakeGitHub answers them. */
export const TASK = "acme/app#7";
export const PR = "https://github.com/acme/app/pull/9";

/** HOST_FINDINGS is what the host's reviewer writes above its ITERATE verdict. It must never reach the server. */
export const HOST_FINDINGS = "BLOCKING: src/x.ts:1 local-only-finding-7f3a; set x to 2.";

/** RUNS is the headless command the fake host is configured with. */
export const RUNS = { "claude-code": ["claude", "-p", "--output-format", "json", "--model", "{model}"] };

/** claudeJson is Claude Code's `--output-format json` for a run whose final message is `result`. */
export const claudeJson = (result: string): string =>
  JSON.stringify({
    type: "result",
    is_error: false,
    result,
    duration_ms: 4200,
    total_cost_usd: 0.42,
    usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 5, cache_creation_input_tokens: 3 },
  });

/** Launched is one headless run the fake host started: its arguments, folder, and environment. */
export interface Launched {
  run: RunMessage;
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  /** input is what the run got on stdin: its prompt, when the command has no `{prompt}`. */
  input?: string;
}

/** fakeSocket is a host's registered socket; `sent` holds what the server sent it. */
function fakeSocket(login: string, machine: string, onSend: (text: string) => void): HubSocket {
  let tag: SocketTag = {
    kind: "runner",
    login,
    runner: { id: `r-${machine}`, login, machine, harnesses: ["claude-code"], runs: ["claude-code"] },
  };
  return { send: onSend, close: () => {}, tag: () => tag, retag: (next) => void (tag = next) };
}

/**
 * hostWorld is an org with one person, ada, whose host `box` is connected to the org's Durable Object through a fake
 * socket. The host side runs the real `handleRun` with a fake harness whose final message `reply` picks per run, and
 * reports back through the same socket path a real host's messages take.
 */
export function hostWorld(
  reply: (run: RunMessage) => string,
  settings: TestSettings = {},
  runs: Record<string, string[]> = RUNS,
  extra: (run: RunMessage) => Partial<RunDeps> = () => ({}),
) {
  const now = { at: 1_000_000 };
  const sql = memorySql();
  const store = new RunStore(sql, () => now.at);
  const log = new EventLog(
    sql,
    () => "acme",
    () => now.at,
  );
  const verdicts = openVerdicts(sql, log);
  const store_ = new HostRuns(memoryKv(), () => now.at);
  const toServer: string[] = [];
  const toHost: string[] = [];
  const launched: Launched[] = [];
  const pending: Promise<unknown>[] = [];
  const localFindings = new Map<string, string>();
  const gh = fakeGitHub();
  const findings: FindingsStore = {
    save: (_dir, run, text) => void localFindings.set(run, text),
    load: (_dir, run) => localFindings.get(run),
  };
  const config = parseConfig({
    org: "acme",
    sources: [{ search: "x" }],
    server: "http://p",
    host: { root: "/w", harnesses: { "claude-code": ["claude", "{prompt}"] }, runs },
  });
  /** host.asleep drops what the server sends, as a sleeping computer's half-open socket does. */
  const host = { asleep: false };
  const hostRunning = new Map<string, Running>();
  const stopped = new Map<string, boolean>();
  // The host pings like a real one, so it is seen awake at the world's clock.
  const socket: HubSocket = fakeSocket("ada", "box", (text) => {
    toHost.push(text);
    if (host.asleep) return;
    const stop = JSON.parse(text) as { type?: string; id?: string };
    if (stop.type === "stop" && stop.id) return stopRun(stop.id, hostRunning, stopped);
    const run = parseRun(text);
    if (run) pending.push(handleRun(run, hostDeps(run)).then(report));
  });
  socket.pingedAt = () => (host.asleep ? 0 : now.at);
  const report = (status: HostStatus) => {
    const text = JSON.stringify(status);
    toServer.push(text);
    hostSocketMessage(socket, text, () => store_);
  };
  const hostDeps = (run: RunMessage): RunDeps => ({
    config,
    login: "ada",
    exec: () => ({ code: 0, stderr: "" }),
    exists: (path) => path.replaceAll("\\", "/") === "/w/repos/app/.git",
    source: githubSource({ fetch: gh.fetcher }),
    findings,
    isolate: () => ({ GH_TOKEN: "" }),
    checkout: () => ({ changed: () => undefined, remove: () => {} }),
    assign: async () => undefined,
    log: () => {},
    running: hostRunning,
    stopped,
    confirm: async (status) => (report(status), true),
    sleep: async () => {},
    report,
    process: (argv, cwd, env, input) => {
      launched.push({ run, argv, cwd, env, ...(input !== undefined && { input }) });
      return { done: Promise.resolve({ code: 0, stdout: claudeJson(reply(run)), stderr: "" }), kill: () => {} };
    },
    ...extra(run),
  });
  const sockets = [socket];
  const link = hostLinkFor("acme", {
    fetch: (request) => handleHostRuns(request, { sockets: () => sockets, runs: store_ }),
  });
  const adapter = hostAdapter(link);
  const spend: SessionSpend[] = [];
  /** seals overrides a run's seals by run id; any other run has one settled seal at the fake pull request's head. */
  const seals: Record<string, CheckpointSeal[]> = {};
  const internal: Internal = {
    // The real grant names the pilot's profile on the run; a verdict record needs it.
    start: async ({ run }) => reserveStart(store, { ...run, profile: "prof_ada", delegation: SEEDED }),
    org: "acme",
    verdicts: async (task) => verdicts.forWorkItem(task),
    appendVerdict: async (record, context) => verdicts.append(record, context),
    reserve: async (record) => reserveStart(store, { delegation: SEEDED, ...record }),
    delegationSpend: async (id) => store.spendFor(id as DelegationId, 500),
    update: async (id, change) => store.update(id, change),
    live: async () => store.live(),
    get: async (id) => store.get(id),
    forTask: async (task) => store.forTask(task),
    unreviewed: async (adapter) => store.unreviewed(adapter),
    unacted: async (adapter) => store.unacted(adapter),
    lease: async () => true,
    recordSpend: async (line) => void spend.push(line),
    sealsSince: async () => 0,
    sealsFor: async (runId) =>
      seals[runId] ?? [seal({ runId, scopes: [scope({ endRef: HEAD_SHA, patchIdentity: identityOf() })] })],
  };
  const org: ReviewSettings = testSettings(gh.fetcher, settings);
  const deps: SyncDeps = { adapter, internal, now: () => now.at, review: hostReview(org, "acme") };
  const leases: PresenceInput[] = [];
  const presence = {
    put: async (input: PresenceInput) => (leases.push(input), input as PresenceRecord),
    release: async () => {},
    runners: async () => sockets.flatMap((s) => (s.tag() as Extract<SocketTag, { kind: "runner" }>).runner ?? []),
  } as unknown as PresenceClient;
  const session: Session = { login: "ada", userId: 42, csrf: "c", accessToken: "gh-token" };
  const starts: HostStartDeps = { session, adapter, internal, presence, now: () => now.at };
  /** settle waits for every run the fake host has in hand to report its end. */
  const settle = async () => {
    while (pending.length > 0) await pending.shift();
  };
  const records = (): RunRecord[] => store.forTask(TASK);
  /** wake is the host coming back: a new hello is accepted, and what it never took is sent again. */
  const wake = () => {
    host.asleep = false;
    socket.retag({ ...(socket.tag() as Extract<SocketTag, { kind: "runner" }>), registeredAt: now.at });
    sendUnstarted(socket, store_);
  };
  /** deliver hands the host a run it was sent earlier, as a late send does after it wakes. */
  const deliver = (run: RunMessage) => void pending.push(handleRun(run, hostDeps(run)).then(report));
  return {
    host,
    wake,
    deliver,
    now,
    store,
    runs: store_,
    sockets,
    toServer,
    toHost,
    launched,
    settle,
    deps,
    starts,
    spend,
    seals,
    leases,
    records,
    gh,
  };
}

/** isHost says a record ran through the host adapter. */
export const isHost = (record: RunRecord): boolean => record.adapter === HOST_ADAPTER;
