import { GitHubUnavailable } from "@/presence/unavailable.ts";
import { KEY_BINDING } from "@/backend/binding.ts";
import type { Config } from "@/config/types.ts";
import type { Fetch } from "@/core/fetch.ts";
import { allowedModels, listModels, modelsFor } from "@/hosted/models.ts";
import { handlePreferences, readPayWith } from "@/hosted/preferences.ts";
import { readStartPlan } from "@/hosted/start-plan.ts";
import { bindingsRoute } from "@/hosted/bindings-route.ts";
import { type OrgPolicyDeps, orgPolicyRoute } from "@/hosted/org-policy-route.ts";
import type { PersonBindings } from "@/hosted/person-bindings.ts";
import { allowed } from "@/web/actions.ts";
import { SETTINGS } from "@/web/assets.ts";
import { CONNECTED_PATH } from "@/worker/connected.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";
import { escapeHtml } from "@/web/html.ts";

/** SettingsDeps is what one signed-in person's settings routes need. */
export interface SettingsDeps {
  /** bindings is undefined for a session from before account IDs were kept; signing in again gives one. */
  bindings?: PersonBindings;
  /** policy reads and, for org owners, writes which payers the org offers (#93). */
  policy?: OrgPolicyDeps;
  /** orgKey is the Worker's ANTHROPIC_API_KEY, which pays for anyone who has not connected a key. */
  orgKey?: string;
  /** cloud is true when the Worker can start cloud sessions: a Managed Agents adapter and an org key. */
  cloud?: boolean;
  config: () => Promise<Config>;
  /** anthropic is the fetch the Anthropic SDK uses; undefined uses the global one. */
  anthropic?: Fetch;
  /** checkIns is where the org's first-session check-ins are kept, which the Connect panel reads. */
  checkIns?: { org: string; presence: PresenceStub };
  /** csrf is the token the page echoes on writes. */
  csrf: string;
  /** login is the signed-in person's GitHub login, shown on the settings page. */
  login: string;
}

/** Paying is whose Anthropic key pays for a person's sessions, and the key. */
interface Paying {
  payer: "personal" | "org" | null;
  key?: string;
  /** connected says whether the person has a key of their own, whether or not it pays. */
  connected: boolean;
}

const json = (status: number, body: unknown) => Response.json(body, { status });

/** payingKey picks the key that pays: the person's own, unless they chose the org's and it is set. */
async function payingKey(deps: SettingsDeps): Promise<Paying> {
  const [own, payWith] = await Promise.all([deps.bindings?.ownKey(), readPayWith(deps.bindings)]);
  const connected = Boolean(own);
  if (own && !(payWith === "org" && deps.orgKey)) return { payer: "personal", key: own, connected };
  return deps.orgKey ? { payer: "org", key: deps.orgKey, connected } : { payer: null, connected };
}

async function models(deps: SettingsDeps): Promise<Response> {
  const { payer, key } = await payingKey(deps);
  if (!key) return Response.json({ payer, models: [] });
  const config = await deps.config().catch(() => undefined);
  if (!config) return json(502, { error: "could not read the org's wboard.yml" });
  try {
    const all = await modelsFor(key, deps.anthropic);
    return Response.json({ payer, ...allowedModels(all, config.models) });
  } catch {
    return json(502, { error: "Anthropic did not list models for this key" });
  }
}

/** connector is the Claude Code line that connects to this board's hosted connector (tier 2). */
const connector = (origin: string, org: string) =>
  `claude mcp add --scope user --transport http wboard ${origin}/${encodeURIComponent(org)}/mcp`;

/** connection answers the Connect panel: the tier-2 line, and whether a session of the person's has checked in. */
async function connection(request: Request, deps: SettingsDeps): Promise<Response> {
  const { checkIns } = deps;
  if (!checkIns) return json(409, { error: "the connector is not available here" });
  const call = new Request(`https://presence.internal${CONNECTED_PATH}${encodeURIComponent(deps.login.toLowerCase())}`);
  call.headers.set(ORG_HEADER, checkIns.org);
  // A failed check still gives the line: the member can copy it and the panel checks again.
  const response = await checkIns.presence.fetch(call).catch(() => undefined);
  const line = connector(new URL(request.url).origin, checkIns.org);
  return Response.json({ line, connected: response?.ok === true });
}

async function connect(request: Request, deps: SettingsDeps, bindings: PersonBindings): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { key?: unknown } | null;
  const key = typeof body?.key === "string" ? body.key.trim() : "";
  if (key.length < 20 || key.length > 400 || /\s/.test(key)) return json(400, { error: "paste an Anthropic API key" });
  // Check the key works before keeping it.
  const usable = await listModels(key, deps.anthropic).then(
    () => true,
    () => false,
  );
  if (!usable) return json(400, { error: "Anthropic did not accept that key" });
  await bindings.connect(key);
  return json(200, { connected: true });
}

const OWNERS = `<section aria-labelledby="owners"><h2 id="owners">Org owners</h2>
<p class="muted">Every repository name in old records, and what each would link to. It stores nothing.</p>
<div class="row"><a class="button" href="backfill">Repository names report</a></div></section>`;

/** settingsPage is the settings page, with the CSRF token and login filled in, and for org owners their links. */
async function settingsPage(deps: SettingsDeps): Promise<Response> {
  const owner = await deps.policy?.isOwner();
  const html = SETTINGS.replace("__WBOARD_TOKEN__", escapeHtml(deps.csrf))
    .replace("__WBOARD_LOGIN__", escapeHtml(deps.login))
    .replace("<!--__WBOARD_OWNERS__-->", owner ? OWNERS : "");
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

async function route(request: Request, path: string, deps: SettingsDeps): Promise<Response | undefined> {
  if (path === "/settings" && request.method === "GET") return settingsPage(deps);
  if (path === "/api/preferences") return handlePreferences(request, deps);
  if (path === "/api/connect" && request.method === "GET") return connection(request, deps);
  if (path === "/api/start-plan" && request.method === "GET") {
    return Response.json(await readStartPlan({ ...deps, cloud: Boolean(deps.cloud) }));
  }
  if (path === "/api/models" && request.method === "GET") return models(deps);
  if (path === "/api/bindings" || path.startsWith("/api/bindings/")) return bindingsRoute(request, path, deps);
  if (path === "/api/org-policy" && deps.policy) return orgPolicyRoute(request, deps.policy);
  if (path === "/api/credentials" && request.method === "GET") {
    const { connected, payer } = await payingKey(deps);
    const anthropic = { connected, canConnect: Boolean(deps.bindings), orgKey: Boolean(deps.orgKey), payer };
    return Response.json({ anthropic });
  }
  if (path !== "/api/credentials/anthropic") return undefined;
  if (!allowed(request, deps.csrf)) return json(403, { error: "refused: not from this page" });
  if (!deps.bindings) return json(409, { error: "sign out and in again to connect a key" });
  if (request.method === "PUT") return connect(request, deps, deps.bindings);
  if (request.method === "DELETE") return (await deps.bindings.remove(KEY_BINDING), json(200, { connected: false }));
  return json(405, { error: "method not allowed" });
}

/**
 * handleSettings answers the settings page and `/api/connect`, `/api/credentials`, `/api/credentials/anthropic`,
 * `/api/models`, `/api/start-plan`, `/api/preferences`, `/api/bindings`, and `/api/org-policy`, or returns undefined.
 * A stored key never leaves the Worker: the page only learns whether one is connected.
 */
export async function handleSettings(request: Request, path: string, deps: SettingsDeps) {
  try {
    return await route(request, path, deps);
  } catch (error) {
    // The dashboard answers a check GitHub did not.
    if (error instanceof GitHubUnavailable) throw error;
    // Log the cause only: the request body may hold a key.
    console.error("wboard settings:", error instanceof Error ? error.message : String(error));
    return json(503, { error: "stored keys are unavailable right now" });
  }
}
