import { expect, test } from "bun:test";
import { ConfigError, parseConfig } from "@/config/parse.ts";
import type { Fetch } from "@/github/client.ts";
import { deriveKey, importKey, seal, unseal } from "@/hosted/crypto.ts";
import { handleSettings, type SettingsDeps } from "@/hosted/settings.ts";
import { personVault } from "@/hosted/vault.ts";
import { routeToOrg } from "@/worker/route.ts";
import { handleVault, VAULT_PATH, type VaultStorage } from "@/worker/vault.ts";

const SECRET = "cd".repeat(32);
const H = "https://board.test";
const GOOD = "sk-ant-good-0123456789abcdef";
const BASE = { org: "acme", sources: [{ search: "org:acme" }] };

/** memory is a Durable Object's key-value storage, kept in a Map. */
function memory(): VaultStorage & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return {
    map,
    get: <T>(key: string) => map.get(key) as T | undefined,
    put: (key, value) => void map.set(key, value),
    delete: (key) => map.delete(key),
  };
}

/** anthropic answers the Models API for GOOD and refuses every other key. */
const anthropic: Fetch = async (input, init) => {
  const headers = new Headers(init.headers);
  // The SDK sends the key as x-api-key or as a bearer token, depending on its version.
  const key = headers.get("x-api-key") ?? headers.get("authorization")?.replace(/^Bearer /, "");
  if (!new URL(input).pathname.endsWith("/v1/models") || key !== GOOD) {
    return Response.json(
      { type: "error", error: { type: "authentication_error", message: "bad key" } },
      { status: 401 },
    );
  }
  const model = (id: string, name: string) => ({
    type: "model",
    id,
    display_name: name,
    created_at: "2026-11-01T00:00:00Z",
  });
  const data = [model("claude-opus-5-5", "Claude Opus 5.5"), model("claude-sonnet-5-5", "Claude Sonnet 5.5")];
  return Response.json({ data, has_more: false, first_id: data[0]!.id, last_id: data[1]!.id });
};

test("models in wboard.yml: an allowlist and a default from it", () => {
  const models = { allow: ["claude-sonnet-5-5"], default: "claude-sonnet-5-5" };
  expect(parseConfig({ ...BASE, models }).models).toEqual(models);
  expect(parseConfig(BASE).models).toBeUndefined();
  expect(() => parseConfig({ ...BASE, models: { allow: ["a"], default: "b" } })).toThrow(ConfigError);
  expect(() => parseConfig({ ...BASE, models: { allow: "a" } })).toThrow(ConfigError);
});

test("the credential key is derived apart from the cookie key", async () => {
  const vaultKey = (await deriveKey(SECRET, "wboard credentials"))!;
  const sealed = await seal(vaultKey, { a: 1 });
  expect(await unseal(vaultKey, sealed)).toEqual({ a: 1 });
  expect(await unseal((await importKey(SECRET))!, sealed)).toBeUndefined();
  expect(await deriveKey("short", "x")).toBeUndefined();
});

test("the vault stores only sealed text, per kind and login, and reads back only for its owner", async () => {
  const storage = memory();
  const presence = { fetch: (request: Request) => handleVault(request, storage) };
  const key = (await deriveKey(SECRET, "wboard credentials"))!;
  const ada = personVault({ org: "acme", login: "Ada", presence, key });
  await ada.put("anthropic", GOOD);
  expect(await ada.get("anthropic")).toBe(GOOD);
  expect(String(storage.map.get("vault:anthropic/ada"))).not.toContain(GOOD);
  storage.map.set("vault:anthropic/bob", storage.map.get("vault:anthropic/ada"));
  expect(await personVault({ org: "acme", login: "bob", presence, key }).get("anthropic")).toBeUndefined();
  await ada.remove("anthropic");
  expect(await ada.get("anthropic")).toBeUndefined();
  expect((await handleVault(new Request(`${H}${VAULT_PATH}../x`), storage)).status).toBe(400);
});

test("the internal vault path is never routed from outside", async () => {
  const reached: string[] = [];
  const forward = async (_org: string, request: Request) => (reached.push(request.url), new Response("hub"));
  const response = await routeToOrg(new Request(`${H}/acme/internal/vault/anthropic/ada`), new Set(["acme"]), forward);
  expect(response.status).toBe(404);
  expect(reached).toEqual([]);
});

async function settingsDeps(extra: Partial<SettingsDeps> = {}): Promise<SettingsDeps> {
  const storage = memory();
  const presence = { fetch: (request: Request) => handleVault(request, storage) };
  const key = (await deriveKey(SECRET, "wboard credentials"))!;
  const models = { allow: ["claude-sonnet-5-5", "claude-opus-5-5"], default: "claude-sonnet-5-5" };
  const config = async () => parseConfig({ ...BASE, models });
  const vault = personVault({ org: "acme", login: `ada-${crypto.randomUUID().slice(0, 8)}`, presence, key });
  return { login: `ada-${crypto.randomUUID()}`, vault, config, anthropic, csrf: "t0k", ...extra };
}

/** ModelsBody is what `/api/models` answers. */
interface ModelsBody {
  payer: string | null;
  default?: string;
  models: { id: string }[];
}

/** CredentialsBody is what `/api/credentials` answers. */
interface CredentialsBody {
  anthropic: { connected: boolean; canConnect: boolean; orgKey: boolean };
}

const read = async <T>(response: Promise<Response>): Promise<T> => (await (await response).json()) as T;

const call = (deps: SettingsDeps, path: string, method = "GET", body?: unknown, token = "t0k") => {
  const headers = { origin: H, "content-type": "application/json", "x-wboard-token": token };
  const request = new Request(`${H}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return handleSettings(request, path, deps) as Promise<Response>;
};

test("a member connects a working key, picks from the allowed models, and removes the key", async () => {
  const deps = await settingsDeps();
  expect((await call(deps, "/api/credentials/anthropic", "PUT", { key: GOOD }, "wrong")).status).toBe(403);
  expect((await call(deps, "/api/credentials/anthropic", "PUT", { key: "sk-ant-refused-000000000" })).status).toBe(400);
  expect((await call(deps, "/api/credentials/anthropic", "PUT", { key: GOOD })).status).toBe(200);
  const status = await read<CredentialsBody>(call(deps, "/api/credentials"));
  expect(status).toEqual({ anthropic: { connected: true, canConnect: true, orgKey: false } });
  expect(JSON.stringify(status)).not.toContain(GOOD);
  const list = await read<ModelsBody>(call(deps, "/api/models"));
  expect(list.payer).toBe("personal");
  expect(list.default).toBe("claude-sonnet-5-5");
  expect(list.models.map((model) => model.id)).toEqual(["claude-opus-5-5", "claude-sonnet-5-5"]);
  expect((await call(deps, "/api/credentials/anthropic", "DELETE")).status).toBe(200);
  expect((await read<CredentialsBody>(call(deps, "/api/credentials"))).anthropic.connected).toBe(false);
});

test("without a personal key the org key pays, and without either nothing does", async () => {
  const org = await settingsDeps({ orgKey: GOOD });
  expect((await read<ModelsBody>(call(org, "/api/models"))).payer).toBe("org");
  const none = await settingsDeps({ vault: undefined });
  expect(await read<ModelsBody>(call(none, "/api/models"))).toEqual({ payer: null, models: [] });
  expect((await call(none, "/api/credentials/anthropic", "PUT", { key: GOOD })).status).toBe(503);
  expect(await handleSettings(new Request(`${H}/api/board`), "/api/board", none)).toBeUndefined();
});
