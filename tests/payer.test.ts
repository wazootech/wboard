import { describe, expect, test } from "bun:test";
import { IMPLICIT_POLICY, ORG_KEY_REF, policyBindings } from "@/backend/org-policy.ts";
import { type OrgPolicy, type PayerChoice, resolvePayer } from "@/backend/payer.ts";
import type { Payer } from "@/core/spend.ts";
import { bindingStore } from "@/hosted/bindings.ts";
import { deriveKey } from "@/hosted/crypto.ts";
import { isOrgOwner } from "@/hosted/org-role.ts";
import { paidStart, payerChoice } from "@/hosted/paid-start.ts";
import { PersonBindings } from "@/hosted/person-bindings.ts";
import { handleSettings, type SettingsDeps } from "@/hosted/settings.ts";
import { personVault } from "@/hosted/vault.ts";
import { handleAction } from "@/web/actions.ts";
import { kvPresence, memoryKv } from "./fixtures/memory-kv.ts";

const H = "https://board.test";
const KEY = "sk-ant-secret-0123456789abcdef";
const BOTH: OrgPolicy = { offers: ["org", "personal"], default: "org" };
const choice = (over: Partial<PayerChoice> = {}): PayerChoice => ({
  saved: null,
  policy: BOTH,
  usable: ["org", "personal"],
  ...over,
});

describe("resolvePayer", () => {
  test("follows the order: one-run choice, then the saved default, then the org's default", () => {
    expect(resolvePayer(choice({ once: "personal", saved: "org" }))).toEqual({
      kind: "pay",
      payer: "personal",
      from: "once",
    });
    expect(resolvePayer(choice({ saved: "personal" }))).toEqual({ kind: "pay", payer: "personal", from: "saved" });
    expect(resolvePayer(choice())).toEqual({ kind: "pay", payer: "org", from: "org" });
    const personalFirst = { offers: ["org", "personal"] as Payer[], default: "personal" as const };
    expect(resolvePayer(choice({ policy: personalFirst }))).toMatchObject({ payer: "personal", from: "org" });
  });

  test("an org that never saved a policy offers both, and the org pays by default", () => {
    expect(IMPLICIT_POLICY).toEqual(BOTH);
    expect(resolvePayer(choice({ policy: IMPLICIT_POLICY }))).toMatchObject({ kind: "pay", payer: "org" });
  });

  test("an offered personal key stays selectable beside the org's default", () => {
    expect(resolvePayer(choice({ once: "personal" }))).toMatchObject({ kind: "pay", payer: "personal" });
    expect(resolvePayer(choice({ saved: "personal" }))).toMatchObject({ kind: "pay", payer: "personal" });
  });

  test("a payer the org does not offer is refused once, and skipped when saved", () => {
    const orgOnly: OrgPolicy = { offers: ["org"], default: "org" };
    expect(resolvePayer(choice({ policy: orgOnly, once: "personal" }))).toMatchObject({ kind: "refuse" });
    expect(resolvePayer(choice({ policy: orgOnly, saved: "personal" }))).toMatchObject({ payer: "org", from: "org" });
  });

  test("a payer that cannot pay asks before another pays, and refuses when no other can", () => {
    const asked = resolvePayer(choice({ saved: "personal", usable: ["org"] }));
    expect(asked).toMatchObject({ kind: "confirm", wanted: "personal", instead: "org" });
    expect(resolvePayer(choice({ usable: [] }))).toMatchObject({ kind: "refuse" });
  });
});

describe("paidStart", () => {
  test("a failed backend answers a confirmation and switches to nobody", async () => {
    const ran: Payer[] = [];
    const run = async (payer: Payer) => {
      ran.push(payer);
      throw new Error("Anthropic is down");
    };
    const answer = await paidStart(choice(), run);
    expect(answer).toEqual({
      wanted: "org",
      instead: "personal",
      reason: expect.stringContaining("the session did not start"),
    });
    expect(ran).toEqual(["org"]);
  });

  test("a confirmed retry runs on the new payer, as a one-run choice", async () => {
    const ran: Payer[] = [];
    const asked = await paidStart(choice({ usable: ["personal"] }), async (payer) => void ran.push(payer));
    expect(asked).toMatchObject({ wanted: "org", instead: "personal" });
    expect(ran).toEqual([]);
    expect(await paidStart(choice({ once: asked!.instead }), async (payer) => void ran.push(payer))).toBeUndefined();
    expect(ran).toEqual(["personal"]);
  });

  test("Start answers 409 with the question and no key", async () => {
    const actions = {
      token: "t0k",
      runners: async () => [],
      message: async () => {},
      start: () => paidStart(choice({ usable: ["org"], saved: "personal" }), async () => {}),
    };
    const headers = { origin: H, "content-type": "application/json", "x-wboard-token": "t0k" };
    const body = JSON.stringify({ runner: "cloud", task: "acme/app#1", harness: "m" });
    const response = (await handleAction(new Request(`${H}/api/start`, { method: "POST", headers, body }), actions))!;
    expect(response.status).toBe(409);
    expect((await response.json()) as unknown).toMatchObject({ confirm: { wanted: "personal", instead: "org" } });
  });
});

/** world is an org's storage, one member's bindings, and the settings routes as that member. */
async function world(owner: boolean) {
  const storage = memoryKv();
  const presence = kvPresence(storage);
  const key = (await deriveKey("ef".repeat(32), "wboard credentials"))!;
  const vault = personVault({ org: "acme", userId: 7, login: "user", presence, key });
  const bindings = new PersonBindings({ org: "acme", userId: 7, presence, vault, now: () => 5 });
  const store = bindingStore("acme", presence, "org");
  const policy = { store, isOwner: async () => owner, csrf: "t0k", now: () => 5 };
  const config = () => Promise.reject(new Error("unused"));
  const deps: SettingsDeps = { bindings, policy, orgKey: KEY, config, csrf: "t0k", login: "ada" };
  const call = async (method: string, body?: unknown) => {
    const headers = { origin: H, "content-type": "application/json", "x-wboard-token": "t0k" };
    const request = new Request(`${H}/api/org-policy`, {
      method,
      headers,
      body: body === undefined ? null : JSON.stringify(body),
    });
    return (await handleSettings(request, "/api/org-policy", deps))!;
  };
  return { storage, bindings, store, call };
}

describe("org policy", () => {
  test("a member who is not an owner cannot change it", async () => {
    const { call, store } = await world(false);
    const response = await call("PUT", { offers: ["personal"], default: "personal" });
    expect(response.status).toBe(403);
    expect(await store.read()).toBeUndefined();
  });

  test("an owner saves it as org bindings that point at the Worker variable, and no answer holds a key", async () => {
    const { call, store, storage, bindings } = await world(true);
    await bindings.connect(KEY);
    const saved = await call("PUT", { offers: ["org", "personal"], default: "personal" });
    expect(saved.status).toBe(200);
    expect((await saved.json()) as unknown).toEqual({ offers: ["org", "personal"], default: "personal" });
    const doc = (await store.read())!;
    expect(doc.bindings.find((binding) => binding.payer === "org")?.credentialRef).toBe(ORG_KEY_REF);
    expect(await (await call("GET")).text()).not.toContain(KEY);
    expect(JSON.stringify(doc)).not.toContain(KEY);
    expect(JSON.stringify(storage.map.get("bindings:org"))).not.toContain(KEY);
    expect(await call("PUT", { offers: [], default: null }).then((r) => r.status)).toBe(400);
  });

  test("a person's saved default and the org's policy feed the order", async () => {
    const { store, bindings } = await world(true);
    await store.write(policyBindings({ offers: ["org", "personal"], default: "personal" }, 5));
    expect(await payerChoice(bindings, undefined, ["org"])).toMatchObject({
      saved: null,
      policy: { default: "personal" },
    });
    await bindings.setPayWith("org");
    expect(await payerChoice(bindings, "personal", ["org"])).toMatchObject({ once: "personal", saved: "org" });
  });
});

test("isOrgOwner is true only for an active admin membership, and throws with no answer", async () => {
  const answer =
    (body: unknown, status = 200) =>
    async () =>
      Response.json(body, { status });
  expect(await isOrgOwner("acme", "t", answer({ role: "admin", state: "active" }))).toBe(true);
  expect(await isOrgOwner("acme", "t", answer({ role: "member", state: "active" }))).toBe(false);
  expect(await isOrgOwner("acme", "t", answer({ role: "admin", state: "pending" }))).toBe(false);
  expect(await isOrgOwner("acme", "t", answer({}, 404))).toBe(false);
  await expect(isOrgOwner("acme", "t", answer({}, 429))).rejects.toMatchObject({ status: 503 });
  await expect(isOrgOwner("acme", "t", answer({}, 403))).rejects.toMatchObject({ status: 403 });
  const offline = () => Promise.reject(new Error("offline"));
  await expect(isOrgOwner("acme", "t", offline)).rejects.toMatchObject({ status: 503 });
});
