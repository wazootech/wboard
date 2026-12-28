import { ManagedAgentsAdapter } from "@/backend/managed-agents.ts";
import { handleAuth } from "@/hosted/auth-routes.ts";
import { codeSpender } from "@/hosted/codes.ts";
import { deriveKey, importKey } from "@/hosted/crypto.ts";
import { dashboard } from "@/hosted/dashboard.ts";
import { serveMcp } from "@/hosted/mcp.ts";
import { serveSessionApi } from "@/hosted/session-api.ts";
import { handleMcpAuth } from "@/hosted/mcp-authorize.ts";
import { notice, redirect } from "@/hosted/notice.ts";
import type { OAuthApp } from "@/hosted/oauth.ts";
import { wellKnown } from "@/hosted/well-known.ts";
import type { Fetch } from "@/core/fetch.ts";
import { githubVerifier, type StillMember, type Verify } from "@/presence/auth.ts";
import { type Hosted, type PresenceStub, rootNote } from "@/worker/route.ts";
import { sessionTokenKey } from "@/worker/session-token.ts";

/** HostedEnv is the Worker secrets the hosted dashboard reads. Without all three, only the presence API is served. */
export interface HostedEnv {
  /** The wboard GitHub App's client ID. */
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** 32 random bytes, as 64 hex digits or base64, that seal session cookies. */
  SESSION_SECRET?: string;
  /** An Anthropic API key that pays for cloud sessions of people who have not connected their own. Optional. */
  ANTHROPIC_API_KEY?: string;
  /** The Managed Agents agent (`agent_…`) cloud sessions run as. With MANAGED_ENVIRONMENT_ID, turns on cloud Start. */
  MANAGED_AGENT_ID?: string;
  /** The Managed Agents environment (`env_…`) cloud sessions run in. */
  MANAGED_ENVIRONMENT_ID?: string;
  /** `on` reads each repository's factory.yaml at Start (#33). Anything else, or unset, is off. */
  WBOARD_FACTORY?: string;
}

/** cloudAdapter is the Managed Agents backend, when the org key, agent, and environment are all set. */
export function cloudAdapter(env: HostedEnv): ManagedAgentsAdapter | undefined {
  const { ANTHROPIC_API_KEY: apiKey, MANAGED_AGENT_ID: agentId, MANAGED_ENVIRONMENT_ID: environmentId } = env;
  return apiKey && agentId && environmentId ? new ManagedAgentsAdapter({ apiKey, agentId, environmentId }) : undefined;
}

const verifiers = new Map<string, Verify>();
const fetcher: Fetch = (input, init) => fetch(input, init);

// A key is kept once it is made, never while it is being made: a request can't wait on another's promise.
const keys = new Map<string, CryptoKey | undefined>();

/** keyFor keeps the key made for one use of one secret. */
export async function keyFor(use: string, secret: string, make: () => Promise<CryptoKey | undefined>) {
  const name = `${use}\n${secret}`;
  if (!keys.has(name)) keys.set(name, await make());
  return keys.get(name);
}

async function oauthApp(env: HostedEnv): Promise<OAuthApp | string> {
  const { GITHUB_CLIENT_ID: clientId, GITHUB_CLIENT_SECRET: clientSecret, SESSION_SECRET: secret } = env;
  if (!clientId || !clientSecret || !secret) return "set GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, and SESSION_SECRET.";
  const [key, vaultKey, mcpKey, sessionKey, listKey] = await Promise.all([
    keyFor("cookie", secret, () => importKey(secret)),
    keyFor("vault", secret, () => deriveKey(secret, "wboard credentials")),
    keyFor("mcp", secret, () => deriveKey(secret, "wboard mcp")),
    keyFor("session", secret, () => sessionTokenKey(secret)),
    keyFor("list", secret, () => deriveKey(secret, "wboard backfill list")),
  ]);
  if (!key || !vaultKey || !mcpKey || !sessionKey || !listKey)
    return "SESSION_SECRET must be 32 bytes, as 64 hex digits or base64.";
  return { clientId, clientSecret, key, vaultKey, mcpKey, sessionKey, listKey };
}

const verifier = (org: string): Verify => {
  let verify = verifiers.get(org);
  if (!verify) verifiers.set(org, (verify = githubVerifier(org)));
  return verify;
};

function root(orgs: Set<string>, configured: boolean): Response {
  if (!configured) return rootNote();
  const list = [...orgs];
  if (list.length === 1) return redirect(`/${list[0]}/`);
  const links = list.map((org) => ({ href: `/${org}/`, label: org }));
  return notice(200, "wboard", "Pick a board.", links, list[0] ? `/${list[0]}/tokens.css` : "");
}

/** createHosted builds the hosted side of the Worker from its secrets: the root page, sign-in, dashboards, and MCP. */
export async function createHosted(
  env: HostedEnv,
  orgs: Set<string>,
  presence: (org: string) => PresenceStub,
  boards: (org: string, login: string) => PresenceStub,
  waitUntil?: (work: Promise<unknown>) => void,
  stillMember?: StillMember,
): Promise<Hosted> {
  const app = await oauthApp(env);
  const now = Date.now;
  const spendCode = codeSpender(presence);
  return {
    root: () => root(orgs, typeof app !== "string"),
    auth: (request) => {
      if (typeof app === "string") return notice(503, "Not set up", `Sign-in is not configured: ${app}`);
      const deps = { app, orgs, verifier, fetch: fetcher, now, spendCode, waitUntil };
      return new URL(request.url).pathname.startsWith("/auth/mcp/")
        ? handleMcpAuth(request, deps)
        : handleAuth(request, deps);
    },
    dashboard: (org, request, path) =>
      dashboard(org, request, path, {
        app,
        verifier,
        presence,
        boards,
        fetch: fetcher,
        now,
        waitUntil,
        anthropicKey: env.ANTHROPIC_API_KEY,
        cloudAdapter: cloudAdapter(env),
        factory: env.WBOARD_FACTORY,
      }),
    mcp: (org, request) =>
      serveMcp(org, request, { app, verifier, presence, boards, fetch: fetcher, now, stillMember }),
    asSession: (org, request, path) => serveSessionApi(org, request, path, { app, presence, now, stillMember }),
    wellKnown: (request) => wellKnown(request, orgs),
  };
}
