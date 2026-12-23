import { spyOn } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { importKey } from "@/hosted/crypto.ts";
import { dashboard } from "@/hosted/dashboard.ts";
import { sessionCookie } from "@/hosted/session.ts";
import { githubVerifier } from "@/presence/auth.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { FakeAdapter } from "./fake-adapter.ts";
import { memorySql } from "./memory-sql.ts";

export const BOARD = "https://board.test";
export const MODEL = "claude-sonnet-5-5";
const KEY = (await importKey("ab".repeat(32)))!;
const APP = {
  clientId: "id",
  clientSecret: "secret",
  key: KEY,
  vaultKey: KEY,
  mcpKey: KEY,
  sessionKey: KEY,
  listKey: KEY,
};

/** Limits are GitHub's secondary limits: requests in flight at once, and requests in a minute. */
export interface Limits {
  atOnce: number;
  aMinute: number;
}

/** fakeGitHub counts each call by what it asks for, and refuses past `limits` as GitHub does. */
export function fakeGitHub(org: string, limits?: Limits) {
  const calls: string[] = [];
  let flying = 0;
  const refused: number[] = [];
  const answer = (path: string): Response => {
    if (path === "/user") return Response.json({ login: "ada", id: 42 });
    if (path === `/orgs/${org}/members/ada`) return new Response(null, { status: 204 });
    if (path === `/repos/${org}/.github/contents/wboard.yml`) return new Response("sources:\n  - project: 1\n");
    if (path.endsWith("/contents/factory.yaml")) return new Response("not found", { status: 404 });
    const repo = new RegExp(`^/repos/${org}/r(\\d+)$`).exec(path);
    if (repo) return Response.json({ id: 1000 + Number(repo[1]), full_name: path.slice(7), created_at: null });
    return new Response("not found", { status: 404 });
  };
  const fetch = (async (input: string | URL | Request) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input));
    calls.push(pathname);
    const over = limits && (flying >= limits.atOnce || calls.length > limits.aMinute);
    flying += 1;
    await Bun.sleep(2);
    flying -= 1;
    if (!over) return answer(pathname);
    refused.push(calls.length);
    return new Response("secondary rate limit", { status: 403, headers: { "retry-after": "60" } });
  }) as typeof globalThis.fetch;
  return { fetch, calls, refused };
}

/** loadWorld is a signed-in person's hosted dashboard over a real PresenceObject and a fake GitHub. */
export async function loadWorld(org: string, factory: string | undefined, limits?: Limits) {
  const sql = memorySql();
  const kv = new Map<string, unknown>();
  const storage = {
    sql,
    transactionSync: sql.transactionSync,
    kv: {
      get: (k: string) => kv.get(k),
      put: (k: string, v: unknown) => void kv.set(k, v),
      delete: (k: string) => kv.delete(k),
      list: () => [],
    },
    setAlarm() {},
    deleteAlarm() {},
  };
  const state = { storage, getWebSockets: () => [], acceptWebSocket() {} } as unknown as DurableObjectState;
  const object = new PresenceObject(state, { SESSION_SECRET: "ef".repeat(32) });
  const gh = fakeGitHub(org, limits);
  spyOn(globalThis, "fetch").mockImplementation(gh.fetch);
  const verify = githubVerifier(org, gh.fetch);
  const anthropic = async () =>
    Response.json({
      data: [{ id: MODEL, display_name: "Sonnet", type: "model", created_at: "2026-01-01T00:00:00Z" }],
      has_more: false,
    });
  const deps = {
    app: APP,
    verifier: () => verify,
    presence: () => object,
    boards: () => object,
    fetch: gh.fetch,
    now: Date.now,
    anthropicKey: `sk-${org}`,
    anthropic: anthropic as unknown as typeof globalThis.fetch,
    cloudAdapter: new FakeAdapter(),
    factory,
  };
  const session = { login: "ada", userId: 42, accessToken: `gho-${org}`, csrf: "c" };
  const cookie = (await sessionCookie(new Request(BOARD), deps, session)).split(";")[0]!;
  /** get asks the dashboard as the signed-in browser does. */
  const get = (url: string) => {
    const path = `/${url}`.split("?")[0]!;
    return dashboard(org, new Request(`${BOARD}/${url}`, { headers: { cookie } }), path, deps);
  };
  return { gh, get, cookie, deps, object };
}
