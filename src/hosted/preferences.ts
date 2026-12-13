import type { Vault } from "@/hosted/vault.ts";
import { allowed } from "@/web/actions.ts";

// Preferences are not secret, but they belong to the person, so they live in their vault beside the key.
const MODEL = "model";
const PAYER = "payer";
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,99}$/;

/** PayWith is whose key a person wants to pay for their sessions when both are there. */
export type PayWith = "personal" | "org";

/** Preferences are a person's saved choices: the default model, and whose key pays. */
export interface Preferences {
  model: string | null;
  /** payWith defaults to the person's own key. */
  payWith: PayWith;
}

/** PreferencesDeps is what the preferences route needs: the person's vault and the page's CSRF token. */
export interface PreferencesDeps {
  vault?: Vault;
  csrf: string;
}

const json = (status: number, body: unknown) => Response.json(body, { status });

/** readPayWith reads whose key a person wants to pay, defaulting to their own. */
export async function readPayWith(vault: Vault | undefined): Promise<PayWith> {
  return (await vault?.get(PAYER)) === "org" ? "org" : "personal";
}

/** readPreferences reads a person's preferences, with defaults for what they never chose. */
export async function readPreferences(vault: Vault | undefined): Promise<Preferences> {
  const [model, payWith] = await Promise.all([vault?.get(MODEL), readPayWith(vault)]);
  return { model: model ?? null, payWith };
}

/**
 * handlePreferences answers `/api/preferences`: GET reads them, and PUT saves `model` and `payWith`, either or both,
 * from this page only.
 */
export async function handlePreferences(request: Request, deps: PreferencesDeps): Promise<Response> {
  if (request.method === "GET") return Response.json(await readPreferences(deps.vault));
  if (request.method !== "PUT") return json(405, { error: "method not allowed" });
  if (!allowed(request, deps.csrf)) return json(403, { error: "refused: not from this page" });
  if (!deps.vault) return json(409, { error: "sign in again to save settings" });
  const body = (await request.json().catch(() => null)) as { model?: unknown; payWith?: unknown } | null;
  const { model, payWith } = body ?? {};
  if (model === undefined && payWith === undefined) return json(400, { error: "nothing to save" });
  if (model !== undefined && (typeof model !== "string" || !MODEL_ID.test(model))) {
    return json(400, { error: "pick a model" });
  }
  if (payWith !== undefined && payWith !== "personal" && payWith !== "org") {
    return json(400, { error: "pick whose key pays" });
  }
  if (typeof model === "string") await deps.vault.put(MODEL, model);
  if (payWith !== undefined) await deps.vault.put(PAYER, payWith);
  return json(200, await readPreferences(deps.vault));
}
