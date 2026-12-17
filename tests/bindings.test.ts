import { expect, test } from "bun:test";
import type { Binding, ScopeBindings } from "@/backend/binding.ts";
import { CAPABILITIES } from "@/backend/managed-agents.ts";
import { parseConfig } from "@/config/parse.ts";
import { deriveKey } from "@/hosted/crypto.ts";
import { bindingStore } from "@/hosted/bindings.ts";
import { PersonBindings } from "@/hosted/person-bindings.ts";
import { handleSettings } from "@/hosted/settings.ts";
import { personVault, type Vault } from "@/hosted/vault.ts";
import { BINDINGS_PATH, handleBindings } from "@/worker/bindings.ts";
import { kvPresence, type MemoryKv, memoryKv } from "./fixtures/memory-kv.ts";

const H = "https://board.test";
const KEY = "sk-ant-secret-0123456789abcdef";

/** Person is one signed-in person's bindings, vault, and the org storage they live in. */
interface Person {
  storage: MemoryKv;
  bindings: PersonBindings;
  vault: Vault;
}

async function person(userId: number, storage = memoryKv()): Promise<Person> {
  const presence = kvPresence(storage);
  const key = (await deriveKey("ef".repeat(32), "wboard credentials"))!;
  const vault = personVault({ org: "acme", userId, login: "user", presence, key });
  return { storage, vault, bindings: new PersonBindings({ org: "acme", userId, presence, vault, now: () => 5 }) };
}

/** call asks the settings routes as this person, from the settings page. */
async function call(who: Person, path: string, method = "GET"): Promise<Response> {
  const headers = { origin: H, "content-type": "application/json", "x-wboard-token": "t0k" };
  const config = async () => parseConfig({ org: "acme", sources: [{ search: "org:acme" }] });
  const deps = { bindings: who.bindings, config, csrf: "t0k", login: "ada" };
  return (await handleSettings(new Request(`${H}${path}`, { method, headers }), path, deps))!;
}

const ids = (doc: ScopeBindings) => doc.bindings.map((binding) => binding.id).toSorted();

test("an old key, model, and payer migrate to bindings, and no answer carries the key", async () => {
  const ada = await person(101);
  await Promise.all([ada.vault.put("anthropic", KEY), ada.vault.put("model", "claude-opus-5-5")]);
  await ada.vault.put("payer", "org");
  const answers = await Promise.all(
    ["/api/bindings", "/api/preferences", "/api/credentials"].map(async (path) => (await call(ada, path)).text()),
  );
  for (const answer of answers) expect(answer).not.toContain(KEY);
  expect(JSON.stringify([...ada.storage.map.entries()])).not.toContain(KEY);
  const { person: own } = JSON.parse(answers[0]!) as { person: ScopeBindings };
  expect(own.default).toBe("org");
  const key = own.bindings.find((binding) => binding.id === "anthropic") as Binding;
  expect(key).toMatchObject({ owner: 101, scope: "person", payer: "personal", model: "claude-opus-5-5" });
  expect(key).toMatchObject({ credentialKind: "api-key", credentialRef: "anthropic", capabilities: CAPABILITIES });
  expect(own.bindings.find((binding) => binding.id === "org")).toMatchObject({ payer: "org", credentialRef: null });
  expect(JSON.parse(answers[1]!)).toEqual({ model: "claude-opus-5-5", payWith: "org" });
  expect(await ada.bindings.ownKey()).toBe(KEY);
});

test("migrating twice changes nothing, even when the old entries change in between", async () => {
  const ada = await person(102);
  await ada.vault.put("anthropic", KEY);
  const first = await ada.bindings.list();
  await ada.vault.put("payer", "org");
  expect(await ada.bindings.list()).toEqual(first);
  const again = await bindingStore("acme", kvPresence(ada.storage), 102).create({ default: null, bindings: [] });
  expect(again).toEqual(first);
  expect(first.default).toBe("anthropic");
  expect(ids(first)).toEqual(["anthropic", "org"]);
});

test("someone with nothing saved gets one org-paid binding, and the list follows their choices", async () => {
  const bob = await person(103);
  expect(ids(await bob.bindings.list())).toEqual(["org"]);
  expect((await bob.bindings.list()).default).toBeNull();
  await bob.bindings.connect(KEY);
  await bob.bindings.setModel("claude-sonnet-5-5");
  const listed = await bob.bindings.list();
  expect(listed.default).toBe("anthropic");
  expect(listed.bindings.map((binding) => binding.model)).toEqual(["claude-sonnet-5-5", "claude-sonnet-5-5"]);
  expect(listed.bindings.find((binding) => binding.id === "anthropic")?.verification).toEqual({
    state: "verified",
    at: 5,
  });
  // Until #130, the old vault entries keep the latest choices too, so a revert loses nothing.
  await bob.bindings.setPayWith("org");
  expect(await bob.vault.get("model")).toBe("claude-sonnet-5-5");
  expect(await bob.vault.get("payer")).toBe("org");
});

test("removing a binding deletes its vault secret, from this page only", async () => {
  const ada = await person(104);
  await ada.bindings.connect(KEY);
  const foreign = new Request(`${H}/api/bindings/anthropic`, { method: "DELETE", headers: { origin: "https://x" } });
  const deps = { bindings: ada.bindings, config: () => Promise.reject(new Error("unused")), csrf: "t0k", login: "a" };
  expect((await handleSettings(foreign, "/api/bindings/anthropic", deps))?.status).toBe(403);
  expect((await call(ada, "/api/bindings/anthropic", "DELETE")).status).toBe(200);
  expect(await ada.vault.get("anthropic")).toBeUndefined();
  expect(ids(await ada.bindings.list())).toEqual(["org"]);
  expect((await ada.bindings.list()).default).toBeNull();
  expect((await call(ada, "/api/bindings/anthropic", "DELETE")).status).toBe(404);
  expect((await call(ada, "/api/bindings/..%2Fx", "DELETE")).status).toBe(404);
});

test("the org-paid binding cannot be removed, and the page is told so", async () => {
  const ada = await person(107);
  await ada.bindings.connect(KEY);
  const refused = await call(ada, "/api/bindings/org", "DELETE");
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as { error: string }).error).toContain("cannot be removed");
  expect(ids(await ada.bindings.list())).toEqual(["anthropic", "org"]);
  const listed = (await (await call(ada, "/api/bindings")).json()) as { person: { bindings: Binding[] } };
  const removable = Object.fromEntries(
    listed.person.bindings.map((binding) => [binding.id, (binding as Binding & { removable: boolean }).removable]),
  );
  expect(removable).toEqual({ anthropic: true, org: false });
});

test("a person's bindings are theirs alone, and the org's bindings live apart from everyone's", async () => {
  const storage = memoryKv();
  const [ada, bob] = await Promise.all([person(105, storage), person(106, storage)]);
  await ada.bindings.connect(KEY);
  expect(ids(await bob.bindings.list())).toEqual(["org"]);
  expect(await bob.bindings.ownKey()).toBeUndefined();
  const org = bindingStore("acme", kvPresence(storage), "org");
  const shared = { ...(await ada.bindings.list()).bindings[0]!, id: "shared", scope: "org" as const, owner: undefined };
  await org.write({ default: "shared", bindings: [shared] });
  const answer = (await (await call(bob, "/api/bindings")).json()) as Record<string, ScopeBindings>;
  expect(ids(answer.org!)).toEqual(["shared"]);
  expect(ids(answer.person!)).toEqual(["org"]);
  expect([...storage.map.keys()].filter((key) => key.startsWith("bindings:")).toSorted()).toEqual([
    "bindings:105",
    "bindings:106",
    "bindings:org",
  ]);
  for (const scope of ["x", "1/2", "org/1"]) {
    expect((await handleBindings(new Request(`${H}${BINDINGS_PATH}${scope}`), storage)).status).toBe(400);
  }
  const bad = new Request(`${H}${BINDINGS_PATH}org`, { method: "PUT", body: "{}" });
  expect((await handleBindings(bad, storage)).status).toBe(400);
});
