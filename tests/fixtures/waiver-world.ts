import { githubRepoReader } from "@/github/repo-reader.ts";
import type { DurableObjectState } from "@cloudflare/workers-types";
import type { RunRecord } from "@/core/run.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import type { SettlementWaiver } from "@/core/seal/waiver.ts";
import { contentHashOf } from "@/core/seal/hash.ts";
import type { WaiverRequest } from "@/worker/waiver-sign.ts";
import { readFacts } from "@/backend/review-policy/facts.ts";
import { importKey } from "@/hosted/crypto.ts";
import { dashboard } from "@/hosted/dashboard.ts";
import { sessionCookie } from "@/hosted/session.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { profileFor } from "@/worker/profile.ts";
import { createRunTables, saveRun } from "@/worker/run-tables.ts";
import { createSealTables, saveSeal } from "@/worker/seal-rows.ts";
import { ORG_HEADER } from "@/worker/route.ts";
import { createWaiverTables } from "@/worker/waiver-rows.ts";
import { memorySql } from "./memory-sql.ts";
import { session } from "./run-world.ts";
import { scope, seal } from "./seal-fixtures.ts";

export const BOARD = "https://board.test";
export const CSRF = "csrf-token";
export const BASE_SHA = "b".repeat(40);
export const HEAD = "a".repeat(40);
export const MERGE_SHA = "c".repeat(40);
const APP = { clientId: "id", clientSecret: "secret", key: (await importKey("ab".repeat(32)))! };

/** Github is what the fake GitHub answers, which a test changes between requests. */
export interface Github {
  head: string;
  line: string;
  permission: { permission: string; role_name: string };
  permissionStatus: number;
  /** userId is the account the permission answer names. */
  userId: number | undefined;
  /** onPermission runs as the permission is read: after the Worker read the seals, before it signs. */
  onPermission?: () => void;
  orgRole: string;
  yml: string;
  pullState: string;
  /** merged says the pull request is merged, by the account `mergedBy`; null is an answer that names none. */
  merged: boolean;
  mergedBy: number | null;
  mergeSha: string | null;
  /** empty answers the comparison with no diff. */
  empty?: boolean;
  urls: string[];
}

const github = (): Github => ({
  head: HEAD,
  line: "one",
  permission: { permission: "write", role_name: "write" },
  permissionStatus: 200,
  userId: 42,
  orgRole: "member",
  yml: "sources:\n  - project: 1\n",
  pullState: "open",
  merged: false,
  mergedBy: 42,
  mergeSha: MERGE_SHA,
  urls: [],
});

function answer(gh: Github, url: URL, accept: string): Response {
  const path = url.pathname;
  const repo = { full_name: "acme/app", default_branch: "main" };
  if (path === "/repos/acme/.github/contents/wboard.yml") return new Response(gh.yml);
  if (path.endsWith("/permission")) {
    gh.onPermission?.();
    return Response.json({ user: { id: gh.userId }, ...gh.permission }, { status: gh.permissionStatus });
  }
  if (path === "/user/memberships/orgs/acme") return Response.json({ role: gh.orgRole, state: "active" });
  if (path === "/repos/acme/app/pulls/5")
    return Response.json({
      state: gh.pullState,
      merged: gh.merged,
      merge_commit_sha: gh.mergeSha,
      merged_by: gh.mergedBy === null ? null : { id: gh.mergedBy, login: "ada" },
      changed_files: 1,
      mergeable: true,
      mergeable_state: "clean",
      html_url: "https://github.com/acme/app/pull/5",
      base: { sha: BASE_SHA, ref: "main", repo },
      head: { sha: gh.head, ref: "wboard-7", repo },
    });
  if (path.startsWith("/repos/acme/app/compare/") && accept.includes("diff")) {
    if (gh.empty) return new Response("");
    return new Response(
      `diff --git a/a.ts b/a.ts\nindex 111..222 100644\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-zero\n+${gh.line}\n`,
    );
  }
  if (path.startsWith("/repos/acme/app/compare/"))
    return Response.json({ files: [{ filename: "a.ts", sha: "c".repeat(40) }] });
  return new Response("not found", { status: 404 });
}

/** Answer is the parts of a route's JSON body the tests read. */
export interface Answer {
  error: string;
  unsettled: unknown[];
  patchIdentity: string;
  waiverId: string;
  sealId: string | null;
  withdrawn: string[];
}

/** echo is a POST body that repeats what a preview showed. */
export function echo(shown: Partial<Answer>) {
  const unsettled = (shown.unsettled as { repository: string }[] | undefined)?.map((s) => s.repository);
  const { patchIdentity, sealId, withdrawn } = shown;
  const why = "checked the diff by hand";
  return { reasonCategory: "capture_unavailable", why, patchIdentity, sealId, unsettled, withdrawn };
}

/** Options shape the run and its seals. */
export interface Options {
  run?: Partial<RunRecord>;
  /** seals defaults to one failed seal; [] leaves the run with none. */
  seals?: (runId: string) => CheckpointSeal[];
  /** predates ends the run before the board began sealing. */
  predates?: boolean;
  profile?: boolean;
}

/** failedScope is a scope whose capture errored. */
export const failedScope = (repository = "acme/app") =>
  scope({ repository, status: "error", failure: "diff_incomplete", endRef: null, patchIdentity: null });

/** waiverWorld is a real PresenceObject with one ended run, a fake GitHub, and a signed-in person. */
export async function waiverWorld(options: Options = {}) {
  const sql = memorySql();
  const kv = new Map<string, unknown>();
  const store = {
    get: <T>(k: string) => kv.get(k) as T | undefined,
    put: (k: string, v: unknown) => void kv.set(k, v),
    delete: (k: string) => kv.delete(k),
    list: () => [],
  };
  const state = {
    storage: { sql, transactionSync: sql.transactionSync, kv: store, setAlarm() {}, deleteAlarm() {} },
    getWebSockets: () => [],
    acceptWebSocket() {},
  } as unknown as DurableObjectState;
  const object = new PresenceObject(state, { SESSION_SECRET: "ef".repeat(32) });
  const internal = (path: string) =>
    object.fetch(new Request(`https://presence.internal${path}`, { headers: { [ORG_HEADER]: "acme" } }));
  createRunTables(sql);
  createSealTables(sql, Date.now() - 1000);
  createWaiverTables(sql);
  const { since } = (await (await internal("/internal/seals/?since")).json()) as { since: number };
  if (options.profile !== false) profileFor(store, { login: "ada", userId: 42 });
  const record = session({
    done: "https://github.com/acme/app/pull/5",
    state: "completed",
    endedAt: options.predates ? since - 1000 : since,
    ...options.run,
  });
  saveRun(sql, record, true);
  const seals = options.seals?.(record.id) ?? [seal({ runId: record.id, capturedAt: since, scopes: [failedScope()] })];
  for (const s of options.predates ? [] : seals) saveSeal(sql, s);
  const gh = github();
  const fetch = (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    gh.urls.push(url.pathname + url.search);
    return answer(gh, url, new Headers(init?.headers).get("accept") ?? "");
  }) as typeof globalThis.fetch;
  const deps = {
    app: { ...APP, vaultKey: APP.key, mcpKey: APP.key, sessionKey: APP.key, listKey: APP.key },
    verifier: () => async () => "ada",
    presence: () => object,
    boards: () => object,
    fetch,
    now: Date.now,
  };
  const cookie = async (userId: number | null = 42) => {
    const value = { login: "ada", userId: userId ?? undefined, accessToken: "gh-ada", csrf: CSRF };
    return (await sessionCookie(new Request(BOARD), { app: deps.app, fetch, now: Date.now }, value)).split(";")[0]!;
  };
  const signedIn = await cookie();
  // A POST with no body previews first, as the page does, and repeats what it was shown.
  const send = async (verb: string, over: { headers?: Record<string, string>; body?: unknown } = {}) => {
    const post = verb !== "settlement-waiver";
    const headers = {
      cookie: signedIn,
      origin: BOARD,
      "content-type": "application/json",
      "x-wboard-token": CSRF,
      ...over.headers,
    };
    const body = post ? (over.body ?? echo((await send("settlement-waiver")).body)) : undefined;
    const path = `/api/runs/${record.id}/${verb}`;
    const request = new Request(`${BOARD}${path}`, {
      method: post ? "POST" : "GET",
      headers,
      body: post ? JSON.stringify(body) : undefined,
    });
    const response = await dashboard("acme", request, path, deps);
    return { status: response.status, body: (await response.json()) as Answer };
  };
  /** sign asks the object to sign directly, as only the Worker can. */
  const sign = async (over: Partial<WaiverRequest> = {}) => {
    const request: WaiverRequest = {
      userId: 42,
      sealId: seals[0]?.id ?? null,
      patchIdentity: "wbdiff-v1:sha256:aa",
      headSha: gh.head,
      scopes: ["acme/app"],
      reasonCategory: "other",
      why: "because",
      withdrawn: [],
      ...over,
    };
    const url = `https://presence.internal/internal/seals/${record.id}/waiver`;
    const headers = { [ORG_HEADER]: "acme" };
    const response = await object.fetch(new Request(url, { method: "POST", headers, body: JSON.stringify(request) }));
    return { status: response.status, body: (await response.json()) as SettlementWaiver & { error?: string } };
  };
  /** capture stores a seal through the object, which logs its settlement as a real capture does. */
  const capture = async (s: CheckpointSeal) => {
    const body = JSON.stringify({ ...s, contentHash: contentHashOf(s) });
    const headers = { [ORG_HEADER]: "acme" };
    const url = "https://presence.internal/internal/seals/";
    await object.fetch(new Request(url, { method: "POST", headers, body }));
  };
  const supersede = (s: CheckpointSeal) => saveSeal(sql, s);
  const rows = () =>
    sql
      .exec("SELECT detail FROM seal_waivers")
      .toArray()
      .map((r) => JSON.parse(String(r.detail)) as SettlementWaiver);
  const events = () => sql.exec("SELECT * FROM events WHERE kind = 'verdict_waiver_recorded'").toArray();
  /** gateIdentity is what the merge gate computes for the same pull request. */
  const gateIdentity = async (): Promise<string> => {
    const review = { pullRequest: record.done!, round: 1, writer: record.id, head: gh.head };
    const checks = (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
      const url = String(input);
      if (!url.includes("/commits/")) return fetch(input, init);
      const empty = { total_count: 0, check_runs: [], statuses: [], check_suites: [] };
      return Response.json(empty);
    }) as typeof globalThis.fetch;
    const { patchIdentity } = await readFacts(githubRepoReader({ fetch: checks }), record.task, review);
    if (!patchIdentity) throw new Error("the gate computed no identity");
    return patchIdentity;
  };
  return {
    gh,
    send,
    sign,
    capture,
    supersede,
    sql,
    rows,
    events,
    record,
    since,
    cookie,
    kv,
    object,
    state,
    deps,
    gateIdentity,
    seals,
    githubFetch: fetch,
  };
}
