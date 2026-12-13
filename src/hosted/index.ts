import { handleAuth } from "@/hosted/auth-routes.ts";
import { deriveKey, importKey } from "@/hosted/crypto.ts";
import { dashboard } from "@/hosted/dashboard.ts";
import { notice, redirect } from "@/hosted/notice.ts";
import type { OAuthApp } from "@/hosted/oauth.ts";
import type { Fetch } from "@/github/client.ts";
import { githubVerifier, type Verify } from "@/presence/auth.ts";
import { type Hosted, type PresenceStub, rootNote } from "@/worker/route.ts";

/** HostedEnv is the Worker secrets the hosted dashboard reads. Without all three, only the presence API is served. */
export interface HostedEnv {
  /** The wboard GitHub App's client ID. */
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** 32 random bytes, as 64 hex digits or base64, that seal session cookies. */
  SESSION_SECRET?: string;
  /** An Anthropic API key that pays for cloud sessions of people who have not connected their own. Optional. */
  ANTHROPIC_API_KEY?: string;
}

const keys = new Map<string, Promise<CryptoKey | undefined>>();
const vaultKeys = new Map<string, Promise<CryptoKey | undefined>>();
const verifiers = new Map<string, Verify>();
const fetcher: Fetch = (input, init) => fetch(input, init);

async function oauthApp(env: HostedEnv): Promise<OAuthApp | string> {
  const { GITHUB_CLIENT_ID: clientId, GITHUB_CLIENT_SECRET: clientSecret, SESSION_SECRET: secret } = env;
  if (!clientId || !clientSecret || !secret) return "set GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, and SESSION_SECRET.";
  if (!keys.has(secret)) keys.set(secret, importKey(secret));
  if (!vaultKeys.has(secret)) vaultKeys.set(secret, deriveKey(secret, "wboard credentials"));
  const [key, vaultKey] = await Promise.all([keys.get(secret), vaultKeys.get(secret)]);
  if (!key || !vaultKey) return "SESSION_SECRET must be 32 bytes, as 64 hex digits or base64.";
  return { clientId, clientSecret, key, vaultKey };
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

/** createHosted builds the browser side of the Worker from its secrets: the root page, sign-in, and dashboards. */
export async function createHosted(
  env: HostedEnv,
  orgs: Set<string>,
  presence: (org: string) => PresenceStub,
  boards: (org: string, login: string) => PresenceStub,
): Promise<Hosted> {
  const app = await oauthApp(env);
  const now = Date.now;
  return {
    root: () => root(orgs, typeof app !== "string"),
    auth: (request) =>
      typeof app === "string"
        ? notice(503, "Not set up", `Sign-in is not configured: ${app}`)
        : handleAuth(request, { app, orgs, verifier, fetch: fetcher, now }),
    dashboard: (org, request, path) =>
      dashboard(org, request, path, {
        app,
        verifier,
        presence,
        boards,
        fetch: fetcher,
        now,
        anthropicKey: env.ANTHROPIC_API_KEY,
      }),
  };
}
