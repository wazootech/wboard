import type { Config } from "@/config/types.ts";
import type { Fetch } from "@/github/client.ts";
import { allowedModels, listModels, type ModelChoice } from "@/hosted/models.ts";
import type { Vault } from "@/hosted/vault.ts";
import { digest } from "@/presence/auth.ts";
import { allowed } from "@/web/actions.ts";
import { SETTINGS } from "@/web/assets.ts";
import { keyedCache } from "@/web/cache.ts";
import { escapeHtml } from "@/web/html.ts";

/** SettingsDeps is what one signed-in person's settings routes need. */
export interface SettingsDeps {
  /** vault is undefined for a session from before account IDs were kept; signing in again gives one. */
  vault?: Vault;
  /** orgKey is the Worker's ANTHROPIC_API_KEY, which pays for anyone who has not connected a key. */
  orgKey?: string;
  config: () => Promise<Config>;
  /** anthropic is the fetch the Anthropic SDK uses; undefined uses the global one. */
  anthropic?: Fetch;
  /** csrf is the token the page echoes on writes. */
  csrf: string;
  /** login is the signed-in person's GitHub login, shown on the settings page. */
  login: string;
}

/** Paying is whose Anthropic key pays for a person's sessions, and the key. */
interface Paying {
  payer: "personal" | "org" | null;
  key?: string;
}

const KIND = "anthropic";
// The default model is not secret, but it belongs to the person, so it lives in their vault beside the key.
const MODEL = "model";
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,99}$/;
// What a key can use depends only on the key, so lists are shared by key, under a hash of it, across people and orgs.
const lists = keyedCache<ModelChoice[]>(5 * 60_000);
const json = (status: number, body: unknown) => Response.json(body, { status });

async function payingKey(deps: SettingsDeps): Promise<Paying> {
  const own = await deps.vault?.get(KIND);
  if (own) return { payer: "personal", key: own };
  return deps.orgKey ? { payer: "org", key: deps.orgKey } : { payer: null };
}

async function models(deps: SettingsDeps): Promise<Response> {
  const { payer, key } = await payingKey(deps);
  if (!key) return Response.json({ payer, models: [] });
  const config = await deps.config().catch(() => undefined);
  if (!config) return json(502, { error: "could not read the org's wboard.yml" });
  try {
    const all = await lists(await digest(key), () => listModels(key, deps.anthropic));
    return Response.json({ payer, ...allowedModels(all, config.models) });
  } catch {
    return json(502, { error: "Anthropic did not list models for this key" });
  }
}

async function connect(request: Request, deps: SettingsDeps, vault: Vault): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { key?: unknown } | null;
  const key = typeof body?.key === "string" ? body.key.trim() : "";
  if (key.length < 20 || key.length > 400 || /\s/.test(key)) return json(400, { error: "paste an Anthropic API key" });
  // Check the key works before keeping it.
  const usable = await listModels(key, deps.anthropic).then(
    () => true,
    () => false,
  );
  if (!usable) return json(400, { error: "Anthropic did not accept that key" });
  await vault.put(KIND, key);
  return json(200, { connected: true });
}

/** settingsPage is the settings page, with the CSRF token and login filled in. */
function settingsPage(deps: SettingsDeps): Response {
  const html = SETTINGS.replace("__WBOARD_TOKEN__", escapeHtml(deps.csrf)).replace(
    "__WBOARD_LOGIN__",
    escapeHtml(deps.login),
  );
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

async function preferences(request: Request, deps: SettingsDeps): Promise<Response> {
  if (request.method === "GET") return Response.json({ model: (await deps.vault?.get(MODEL)) ?? null });
  if (request.method !== "PUT") return json(405, { error: "method not allowed" });
  if (!allowed(request, deps.csrf)) return json(403, { error: "refused: not from this page" });
  if (!deps.vault) return json(409, { error: "sign in again to save settings" });
  const body = (await request.json().catch(() => null)) as { model?: unknown } | null;
  const model = typeof body?.model === "string" ? body.model : "";
  if (!MODEL_ID.test(model)) return json(400, { error: "pick a model" });
  await deps.vault.put(MODEL, model);
  return json(200, { model });
}

async function route(request: Request, path: string, deps: SettingsDeps): Promise<Response | undefined> {
  if (path === "/settings" && request.method === "GET") return settingsPage(deps);
  if (path === "/api/preferences") return preferences(request, deps);
  if (path === "/api/models" && request.method === "GET") return models(deps);
  if (path === "/api/credentials" && request.method === "GET") {
    const connected = Boolean(await deps.vault?.get(KIND));
    return Response.json({ anthropic: { connected, canConnect: Boolean(deps.vault), orgKey: Boolean(deps.orgKey) } });
  }
  if (path !== "/api/credentials/anthropic") return undefined;
  if (!allowed(request, deps.csrf)) return json(403, { error: "refused: not from this page" });
  if (!deps.vault) return json(409, { error: "sign out and in again to connect a key" });
  if (request.method === "PUT") return connect(request, deps, deps.vault);
  if (request.method === "DELETE") return (await deps.vault.remove(KIND), json(200, { connected: false }));
  return json(405, { error: "method not allowed" });
}

/**
 * handleSettings answers the settings page and `/api/credentials`, `/api/credentials/anthropic`, `/api/models`, and
 * `/api/preferences`, or returns undefined.
 * A stored key never leaves the Worker: the page only learns whether one is connected.
 */
export async function handleSettings(request: Request, path: string, deps: SettingsDeps) {
  try {
    return await route(request, path, deps);
  } catch (error) {
    // Log the cause only: the request body may hold a key.
    console.error("wboard settings:", error instanceof Error ? error.message : String(error));
    return json(503, { error: "stored keys are unavailable right now" });
  }
}
