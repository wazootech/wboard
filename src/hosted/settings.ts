import type { Config } from "@/config/types.ts";
import type { Fetch } from "@/github/client.ts";
import { allowedModels, listModels, type ModelList } from "@/hosted/models.ts";
import type { Vault } from "@/hosted/vault.ts";
import { allowed } from "@/web/actions.ts";
import { keyedCache } from "@/web/cache.ts";

/** SettingsDeps is what one signed-in person's settings routes need. */
export interface SettingsDeps {
  login: string;
  /** vault is undefined when the Worker has no key to seal credentials with. */
  vault?: Vault;
  /** orgKey is the Worker's ANTHROPIC_API_KEY, which pays for anyone who has not connected a key. */
  orgKey?: string;
  config: () => Promise<Config>;
  /** anthropic is the fetch the Anthropic SDK uses; undefined uses the global one. */
  anthropic?: Fetch;
  /** csrf is the token the page echoes on writes. */
  csrf: string;
}

/** Payer says whose Anthropic key pays: the person's own, the org's, or nobody's. */
export type Payer = "personal" | "org" | null;

const KIND = "anthropic";
const lists = keyedCache<ModelList>(5 * 60_000);
const json = (status: number, body: unknown) => Response.json(body, { status });

/** payingKey returns the key that pays for this person's sessions: their own if connected, else the org's. */
export async function payingKey(deps: SettingsDeps): Promise<{ payer: Payer; key?: string }> {
  const own = await deps.vault?.get(KIND);
  if (own) return { payer: "personal", key: own };
  return deps.orgKey ? { payer: "org", key: deps.orgKey } : { payer: null };
}

async function models(deps: SettingsDeps): Promise<Response> {
  const { payer, key } = await payingKey(deps);
  if (!key) return Response.json({ payer, models: [] });
  const load = async () => allowedModels(await listModels(key, deps.anthropic), (await deps.config()).models);
  try {
    return Response.json({ payer, ...(await lists(`${payer}\n${deps.login}`, load)) });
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

/**
 * handleSettings answers `/api/credentials`, `/api/credentials/anthropic`, and `/api/models`, or returns undefined.
 * A stored key never leaves the Worker: the page only learns whether one is connected.
 */
export async function handleSettings(request: Request, path: string, deps: SettingsDeps) {
  if (path === "/api/models" && request.method === "GET") return models(deps);
  if (path === "/api/credentials" && request.method === "GET") {
    const connected = Boolean(await deps.vault?.get(KIND));
    return Response.json({ anthropic: { connected, canConnect: Boolean(deps.vault), orgKey: Boolean(deps.orgKey) } });
  }
  if (path !== "/api/credentials/anthropic") return undefined;
  if (!deps.vault) return json(503, { error: "storing keys is not set up on this server" });
  if (!allowed(request, deps.csrf)) return json(403, { error: "refused: not from this page" });
  if (request.method === "PUT") return connect(request, deps, deps.vault);
  if (request.method === "DELETE") return (await deps.vault.remove(KIND), json(200, { connected: false }));
  return json(405, { error: "method not allowed" });
}
