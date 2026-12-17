import { expect, test } from "bun:test";
import { policyBindings } from "@/backend/org-policy.ts";
import { bindingStore } from "@/hosted/bindings.ts";
import { ConfigError, parseConfig } from "@/config/parse.ts";
import type { Fetch } from "@/github/client.ts";
import { deriveKey, importKey, seal, unseal } from "@/hosted/crypto.ts";
import { handleSettings, type SettingsDeps } from "@/hosted/settings.ts";
import { PersonBindings } from "@/hosted/person-bindings.ts";
import { personVault, type Vault } from "@/hosted/vault.ts";
import { profileFor } from "@/worker/profile.ts";
import { routeToOrg } from "@/worker/route.ts";
import { handleVault, VAULT_PATH } from "@/worker/vault.ts";
import { kvPresence, memoryKv as memory } from "./fixtures/memory-kv.ts";

const SECRET = "cd".repeat(32);
const H = "https://board.test";
const GOOD = "sk-ant-good-0123456789abcdef";
const OTHER = "sk-ant-other-0123456789abcdef";
const BASE = { org: "acme", sources: [{ search: "org:acme" }] };

const model = (id: string, name: string) => ({
  type: "model",
  id,
  display_name: name,
  created_at: "2026-11-01T00:00:00Z",
});
/** MODELS is what each working key may use. */
const MODELS: Record<string, ReturnType<typeof model>[]> = {
  [GOOD]: [model("claude-opus-5-5", "Claude Opus 5.5"), model("claude-sonnet-5-5", "Claude Sonnet 5.5")],
  [OTHER]: [model("claude-sonnet-5-5", "Claude Sonnet 5.5")],
};

/** anthropic answers the Models API for the keys in MODELS and refuses every other key. */
const anthropic: Fetch = async (input, init) => {
  const headers = new Headers(init.headers);
  // The SDK sends the key as x-api-key or as a bearer token, depending on its version.
  const key = headers.get("x-api-key") ?? headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  const data = MODELS[key];
  if (!new URL(input).pathname.endsWith("/v1/models") || !data) {
    return Response.json(
      { type: "error", error: { type: "authentication_error", message: "bad key" } },
      { status: 401 },
    );
  }
  return Response.json({ data, has_more: false, first_id: data[0]!.id, last_id: data.at(-1)!.id });
};

test("models in wboard.yml: an allowlist and a default from it", () => {
  const models = { allow: ["claude-sonnet-5-5"], default: "claude-sonnet-5-5" };
  expect(parseConfig({ ...BASE, models }).models).toEqual(models);
  expect(parseConfig(BASE).models).toBeUndefined();
  expect(() => parseConfig({ ...BASE, models: { allow: ["a"], default: "b" } })).toThrow(ConfigError);
  expect(() => parseConfig({ ...BASE, models: { allow: "a" } })).toThrow(ConfigError);
  // An empty `models:` reads as null and means no limit, like an empty `fields:`.
  expect(parseConfig({ ...BASE, models: null }).models).toBeUndefined();
  expect(parseConfig({ ...BASE, models: { allow: ["a", "a"] } }).models?.allow).toEqual(["a"]);
});

test("the credential key is derived apart from the cookie key", async () => {
  const vaultKey = (await deriveKey(SECRET, "wboard credentials"))!;
  const sealed = await seal(vaultKey, { a: 1 });
  expect(await unseal(vaultKey, sealed)).toEqual({ a: 1 });
  expect(await unseal((await importKey(SECRET))!, sealed)).toBeUndefined();
  expect(await deriveKey("short", "x")).toBeUndefined();
});

test("the vault stores only sealed text, per kind and profile, and reads back only for its owner", async () => {
  const storage = memory();
  const presence = { fetch: (request: Request) => handleVault(request, storage) };
  const key = (await deriveKey(SECRET, "wboard credentials"))!;
  const ada = personVault({ org: "acme", userId: 101, login: "user", presence, key });
  await ada.put("anthropic", GOOD);
  expect(await ada.get("anthropic")).toBe(GOOD);
  const slots = [...storage.map.keys()].filter((name) => name.startsWith("vault:anthropic/"));
  expect(slots).toHaveLength(1);
  const sealed = storage.map.get(slots[0]!);
  expect(typeof sealed).toBe("string");
  expect(String(sealed)).not.toContain(GOOD);
  // A value copied to another account's profile slot or its legacy account-ID slot, as a reused login might hope for,
  // does not open there.
  const other = personVault({ org: "acme", userId: 202, login: "user", presence, key });
  const otherProfile = profileFor(storage, { login: "user", userId: 202 });
  storage.map.set(`vault:anthropic/${otherProfile.id}`, sealed);
  expect(await other.get("anthropic")).toBeUndefined();
  storage.map.delete(`vault:anthropic/${otherProfile.id}`);
  storage.map.set("vault:anthropic/202", sealed);
  expect(await other.get("anthropic")).toBeUndefined();
  await ada.remove("anthropic");
  expect(await ada.get("anthropic")).toBeUndefined();
  for (const name of ["../x", "anthropic/ada", "anthropic/1/2"]) {
    expect((await handleVault(new Request(`${H}${VAULT_PATH}${name}`), storage)).status).toBe(400);
  }
});

test("the internal vault path is never routed from outside, however it is spelled", async () => {
  const reached: string[] = [];
  const forward = async (_org: string, request: Request) => (
    reached.push(new URL(request.url).pathname),
    new Response()
  );
  const spellings = [
    "/internal/vault/anthropic/1",
    "//internal/vault/a/1",
    "/%69nternal/vault/a/1",
    "/x/../internal/vault/a/1",
  ];
  for (const path of spellings) await routeToOrg(new Request(`${H}/acme${path}`), new Set(["acme"]), forward);
  expect(reached.filter((path) => path.startsWith(VAULT_PATH))).toEqual([]);
});

let nextId = 1000;

async function settingsDeps(extra: Partial<SettingsDeps> = {}, vaultFor?: Vault): Promise<SettingsDeps> {
  const presence = kvPresence(memory());
  const key = (await deriveKey(SECRET, "wboard credentials"))!;
  const models = { allow: ["claude-sonnet-5-5", "claude-opus-5-5"], default: "claude-sonnet-5-5" };
  const config = async () => parseConfig({ ...BASE, models });
  const userId = nextId++;
  const vault = vaultFor ?? personVault({ org: "acme", userId, login: "user", presence, key });
  const bindings = new PersonBindings({ org: "acme", userId, presence, vault, now: () => 1 });
  return { bindings, config, anthropic, csrf: "t0k", login: "ada", ...extra };
}

/** ModelsBody is what `/api/models` answers. */
interface ModelsBody {
  payer: string | null;
  default?: string;
  models: { id: string }[];
}

/** CredentialsBody is what `/api/credentials` answers. */
interface CredentialsBody {
  anthropic: { connected: boolean; canConnect: boolean; orgKey: boolean; payer: string | null };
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
  expect(status).toEqual({ anthropic: { connected: true, canConnect: true, orgKey: false, payer: "personal" } });
  expect(JSON.stringify(status)).not.toContain(GOOD);
  const list = await read<ModelsBody>(call(deps, "/api/models"));
  expect(list.payer).toBe("personal");
  expect(list.default).toBe("claude-sonnet-5-5");
  expect(list.models.map((model) => model.id)).toEqual(["claude-opus-5-5", "claude-sonnet-5-5"]);
  expect((await call(deps, "/api/credentials/anthropic", "DELETE")).status).toBe(200);
  expect((await read<CredentialsBody>(call(deps, "/api/credentials"))).anthropic.connected).toBe(false);
});

test("a personal key pays before the org key, and without either nothing does", async () => {
  const both = await settingsDeps({ orgKey: OTHER });
  expect((await read<ModelsBody>(call(both, "/api/models"))).payer).toBe("org");
  await call(both, "/api/credentials/anthropic", "PUT", { key: GOOD });
  expect((await read<ModelsBody>(call(both, "/api/models"))).payer).toBe("personal");
  const none = await settingsDeps({ bindings: undefined });
  expect(await read<ModelsBody>(call(none, "/api/models"))).toEqual({ payer: null, models: [] });
  expect((await read<CredentialsBody>(call(none, "/api/credentials"))).anthropic.canConnect).toBe(false);
  expect((await call(none, "/api/credentials/anthropic", "PUT", { key: GOOD })).status).toBe(409);
  expect(await handleSettings(new Request(`${H}/api/board`), "/api/board", none)).toBeUndefined();
});

test("with both keys, a person picks whose key pays, and the models follow", async () => {
  const both = await settingsDeps({ orgKey: OTHER });
  await call(both, "/api/credentials/anthropic", "PUT", { key: GOOD });
  const personalModels = await read<ModelsBody>(call(both, "/api/models"));
  expect(personalModels.payer).toBe("personal");
  expect((await call(both, "/api/preferences", "PUT", { payWith: "org" }, "wrong")).status).toBe(403);
  expect((await call(both, "/api/preferences", "PUT", { payWith: "someone" })).status).toBe(400);
  expect((await call(both, "/api/preferences", "PUT", {})).status).toBe(400);
  const saved = await read(call(both, "/api/preferences", "PUT", { payWith: "org" }));
  expect(saved).toEqual({ model: null, payWith: "org" });
  const orgModels = await read<ModelsBody>(call(both, "/api/models"));
  expect(orgModels.payer).toBe("org");
  expect(orgModels.models).not.toEqual(personalModels.models);
  expect((await read<CredentialsBody>(call(both, "/api/credentials"))).anthropic).toMatchObject({
    connected: true,
    payer: "org",
  });
  // Choosing the org's key does nothing once there is none: the person's own key pays.
  const alone = await settingsDeps();
  await call(alone, "/api/credentials/anthropic", "PUT", { key: GOOD });
  await call(alone, "/api/preferences", "PUT", { payWith: "org" });
  expect((await read<ModelsBody>(call(alone, "/api/models"))).payer).toBe("personal");
});

test("the model list follows the paying key, not the person: a swapped key shows its own models", async () => {
  const deps = await settingsDeps();
  await call(deps, "/api/credentials/anthropic", "PUT", { key: GOOD });
  const ids = async () => (await read<ModelsBody>(call(deps, "/api/models"))).models.map((model) => model.id);
  expect(await ids()).toEqual(["claude-opus-5-5", "claude-sonnet-5-5"]);
  await call(deps, "/api/credentials/anthropic", "PUT", { key: OTHER });
  expect(await ids()).toEqual(["claude-sonnet-5-5"]);
  // Another org's allowlist applies to the same key at once.
  const narrow = async () => parseConfig({ ...BASE, models: { allow: ["claude-opus-5-5"] } });
  const elsewhere = await settingsDeps({ orgKey: GOOD, config: narrow });
  expect((await read<ModelsBody>(call(elsewhere, "/api/models"))).models.map((model) => model.id)).toEqual([
    "claude-opus-5-5",
  ]);
});

test("writes need this page's origin and token; failures say what failed", async () => {
  const deps = await settingsDeps({ orgKey: GOOD });
  expect((await call(deps, "/api/credentials/anthropic", "DELETE", undefined, "wrong")).status).toBe(403);
  const foreign = new Request(`${H}/api/credentials/anthropic`, {
    method: "PUT",
    headers: { origin: "https://evil.test", "content-type": "application/json", "x-wboard-token": "t0k" },
    body: JSON.stringify({ key: GOOD }),
  });
  expect((await handleSettings(foreign, "/api/credentials/anthropic", deps))?.status).toBe(403);
  const noConfig = await settingsDeps({ orgKey: GOOD, config: () => Promise.reject(new Error("404")) });
  const broken = await call(noConfig, "/api/models");
  expect(broken.status).toBe(502);
  expect(await broken.text()).toContain("wboard.yml");
  const down = { get: () => Promise.reject(new Error("down")), put: async () => {}, remove: async () => {} };
  const outage = await call(await settingsDeps({}, down), "/api/credentials");
  expect(outage.status).toBe(503);
});

test("the settings page carries the login and CSRF token, escaped", async () => {
  const page = await call(await settingsDeps({ login: 'a"<b', csrf: "t0k" }), "/settings");
  expect(page.headers.get("content-type")).toContain("text/html");
  const html = await page.text();
  expect(html).toContain('content="a&quot;&lt;b"');
  expect(html).toContain('content="t0k"');
  expect(html).not.toContain("__WBOARD_");
});

test("the default model is saved with the account, from this page only", async () => {
  const deps = await settingsDeps();
  expect(await read(call(deps, "/api/preferences"))).toEqual({ model: null, payWith: "personal" });
  expect((await call(deps, "/api/preferences", "PUT", { model: "claude-opus-5-5" }, "wrong")).status).toBe(403);
  expect((await call(deps, "/api/preferences", "PUT", { model: "no spaces allowed" })).status).toBe(400);
  expect((await call(deps, "/api/preferences", "PUT", { model: "claude-opus-5-5" })).status).toBe(200);
  expect(await read(call(deps, "/api/preferences"))).toEqual({ model: "claude-opus-5-5", payWith: "personal" });
  // Another browser is just another request with the same account: the bindings, not the browser, keep the choice.
  expect((await deps.bindings?.list())?.bindings.map((binding) => binding.model)).toEqual(["claude-opus-5-5"]);
  const old = await settingsDeps({ bindings: undefined });
  expect((await call(old, "/api/preferences", "PUT", { model: "claude-opus-5-5" })).status).toBe(409);
  expect((await call(deps, "/api/preferences", "DELETE")).status).toBe(405);
});

/** PlanBody is what `/api/start-plan` answers. */
interface PlanBody {
  backend: string;
  model: string | null;
  payer: string | null;
  payerName: string | null;
  payLabel: string | null;
  asks: boolean;
  ready: boolean;
  fix?: string;
  note?: string;
}

test("the start plan names backend, model, and payer, and says what to fix when the backend is unavailable", async () => {
  const plan = (deps: SettingsDeps) => read<PlanBody>(call(deps, "/api/start-plan"));
  // Without a cloud backend there is nothing to launch, and the fix names what the Worker needs.
  const off = await plan(await settingsDeps({ orgKey: GOOD }));
  expect(off).toMatchObject({ backend: "Claude Managed Agents", model: null, payer: null, ready: false });
  expect(off.fix).toContain("MANAGED_AGENT_ID or MANAGED_ENVIRONMENT_ID");
  expect(off.fix).not.toContain("ANTHROPIC_API_KEY");
  expect((await plan(await settingsDeps({ cloud: true }))).fix).toContain("ANTHROPIC_API_KEY is not set");

  const deps = await settingsDeps({ orgKey: GOOD, cloud: true });
  expect(await plan(deps)).toEqual({
    backend: "Claude Managed Agents",
    model: "claude-sonnet-5-5",
    payer: "org",
    payerName: "the org's key",
    payLabel: "the org's key pays",
    asks: false,
    ready: true,
  });
  // The saved model is the one named.
  await call(deps, "/api/preferences", "PUT", { model: "claude-opus-5-5" });
  expect((await plan(deps)).model).toBe("claude-opus-5-5");
  // Choosing one's own key cannot pay for cloud: the label names the org's key, which Start asks about first.
  await call(deps, "/api/preferences", "PUT", { payWith: "personal" });
  await call(deps, "/api/credentials/anthropic", "PUT", { key: OTHER });
  const own = await plan(deps);
  expect(own).toMatchObject({ payer: "org", payLabel: "asks first, then the org's key pays", asks: true, ready: true });
  expect(own.payLabel).not.toContain("your own key");
  expect(own.note).toContain("Start asks before");
  expect(own.note?.[0]).toBe(own.note?.[0]?.toUpperCase());
  expect(own.fix).toBeUndefined();

  // A key Anthropic refuses and an allowlist that matches nothing each say what to change.
  const refused = await plan(await settingsDeps({ orgKey: "sk-ant-refused-000000000", cloud: true }));
  expect(refused).toMatchObject({ payer: "org", ready: false });
  expect(refused.fix).toContain("ANTHROPIC_API_KEY");
  const none = async () => parseConfig({ ...BASE, models: { allow: ["claude-nothing"] } });
  const empty = await plan(await settingsDeps({ orgKey: GOOD, cloud: true, config: none }));
  expect(empty).toMatchObject({ model: null, ready: false });
  expect(empty.fix).toContain("models.allow");
  expect(JSON.stringify([off, refused, empty])).not.toContain(GOOD);
});

test("the start plan refuses without a way to pay, without an account, or with an unreadable wboard.yml", async () => {
  const plan = (deps: SettingsDeps) => read<PlanBody>(call(deps, "/api/start-plan"));
  // A session with no account ID cannot start cloud sessions, so the plan says to sign in again.
  const noAccount = await plan(await settingsDeps({ orgKey: GOOD, cloud: true, bindings: undefined }));
  expect(noAccount).toMatchObject({ ready: false, model: null });
  expect(noAccount.fix).toContain("Sign out and in again");
  // An org that offers only personal keys refuses cloud, since only the org's key can pay for it.
  const presence = kvPresence(memory());
  const key = (await deriveKey(SECRET, "wboard credentials"))!;
  const vault = personVault({ org: "acme", userId: 99, login: "user", presence, key });
  const bindings = new PersonBindings({ org: "acme", userId: 99, presence, vault, now: () => 1 });
  await bindingStore("acme", presence, "org").write(policyBindings({ offers: ["personal"], default: "personal" }, 1));
  const deps = await settingsDeps({ orgKey: GOOD, cloud: true, bindings });
  const refused = await plan(deps);
  expect(refused).toMatchObject({ ready: false, payer: null, payLabel: null });
  expect(refused.fix).toContain("Ask an org owner to offer the org's key");
  // An unreadable wboard.yml says so.
  const broken = async () => {
    throw new Error("bad yaml");
  };
  const unreadable = await plan(await settingsDeps({ orgKey: GOOD, cloud: true, config: broken }));
  expect(unreadable).toMatchObject({ ready: false });
  expect(unreadable.fix).toContain("wboard.yml");
});
