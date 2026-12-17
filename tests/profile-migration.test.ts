import { expect, test } from "bun:test";
import type { MessageRecord } from "@/core/message.ts";
import { PresenceStore } from "@/presence/store.ts";
import { adoptMessages } from "@/worker/message-adopt.ts";
import { MessageStore } from "@/worker/messages.ts";
import { rememberUser } from "@/worker/known-users.ts";
import { profileFor, profileOfAccount, profileOfLogin } from "@/worker/profile.ts";
import { handleVault, LOGIN_HEADER } from "@/worker/vault.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { memoryKv } from "./fixtures/memory-kv.ts";

const vault = (kv: ReturnType<typeof memoryKv>, method: string, login: string, userId: number, body?: string) =>
  handleVault(
    new Request(`https://p.test/internal/vault/anthropic/${userId}`, {
      method,
      body,
      headers: { [LOGIN_HEADER]: login },
    }),
    kv,
  );

test("a vault value kept under the account ID is read once, moved to the profile key, and deleted", async () => {
  const kv = memoryKv();
  kv.put("vault:anthropic/7", "sealed-old");
  const answer = await vault(kv, "GET", "ada", 7);
  expect(await answer.json()).toEqual({ sealed: "sealed-old" });
  const profile = profileFor(kv, { login: "ada", userId: 7 });
  expect(kv.get(`vault:anthropic/${profile.id}`)).toBe("sealed-old");
  expect(kv.get("vault:anthropic/7")).toBeUndefined();
  expect(await (await vault(kv, "GET", "ada-renamed", 7)).json()).toEqual({ sealed: "sealed-old" });
});

test("new vault values key on the profile, and an account that takes a renamed login cannot read them", async () => {
  const kv = memoryKv();
  await vault(kv, "PUT", "ada", 7, "sealed");
  expect([...kv.map.keys()].filter((key) => key.startsWith("vault:"))).toEqual([
    `vault:anthropic/${profileFor(kv, { login: "ada", userId: 7 }).id}`,
  ]);
  expect((await vault(kv, "GET", "ada", 8)).status).toBe(404);
  expect((await vault(kv, "DELETE", "ada", 7)).status).toBe(204);
  expect((await vault(kv, "GET", "ada", 7)).status).toBe(404);
});

const input = { task: "acme/app#1", session: "s1", harness: "codex", activity: "coding" } as const;

test("a lease holds its holder's profile, and another account under the same login cannot renew or release it", () => {
  const store = new PresenceStore(() => 0);
  const held = store.put("ada", input, "prof_a");
  expect(held.ok && held.record.profile).toBe("prof_a");
  expect(store.put("ada", input, "prof_b").ok).toBe(false);
  expect(store.release("ada", input.task, "prof_b")).toBe("forbidden");
  expect(store.put("ada", input, "prof_a").ok).toBe(true);
  expect(store.release("ada", input.task, "prof_a")).toBe("released");
});

test("a lease claimed before profiles is compared by login alone", () => {
  const store = new PresenceStore(() => 0);
  store.put("ada", input);
  expect(store.put("ada", input, "prof_a").ok).toBe(true);
});

const person = (id: string) => ({ kind: "person" as const, id });
const draft = { kind: "note", body: "hi", idempotencyKey: "k" };

function store() {
  let n = 0;
  return new MessageStore(
    memorySql(),
    () => 1,
    () => `msg_${++n}`,
  );
}

test("adopt rewrites the owners and person addresses of the account that holds them, and only that account", () => {
  const messages = store();
  messages.send({ ...draft, from: person("grace"), to: person("ada") }, { from: [3], to: [7] });
  messages.send({ ...draft, idempotencyKey: "k2", from: person("grace"), to: person("cy") }, { from: [3], to: [9] });
  expect(adoptMessages(messages, "prof_a", 7)).toBe(1);
  const [first, second] = [messages.get("msg_1"), messages.get("msg_2")] as MessageRecord[];
  expect(first.to).toEqual(person("prof_a"));
  expect(first.owners).toEqual({ from: [3], to: ["prof_a"] });
  expect(second.to).toEqual(person("cy"));
  expect(messages.inbox([person("prof_a")]).map((message) => message.id)).toEqual(["msg_1"]);
  expect(messages.inbox([person("ada")])).toEqual([]);
  expect(adoptMessages(messages, "prof_a", 7)).toBe(0);
});

test("an account that takes a login adopts none of the previous holder's mail, whoever verifies first", () => {
  const messages = store();
  messages.send({ ...draft, from: person("grace"), to: person("ada") }, { from: [3], to: [7] });
  expect(adoptMessages(messages, "prof_new", 8)).toBe(0);
  expect(messages.inbox([person("prof_new")])).toEqual([]);
  expect(messages.get("msg_1")!.to).toEqual(person("ada"));
  expect(adoptMessages(messages, "prof_old", 7)).toBe(1);
  expect(messages.inbox([person("prof_old")]).map((message) => message.id)).toEqual(["msg_1"]);
});

test("a holder who renamed before first verifying still adopts the mail to their old login", () => {
  const messages = store();
  messages.send({ ...draft, from: person("grace"), to: person("old-login") }, { from: [3], to: [7] });
  expect(adoptMessages(messages, "prof_a", 7)).toBe(1);
  expect(messages.inbox([person("prof_a")]).map((message) => message.id)).toEqual(["msg_1"]);
});

test("mail sent with no owners names no account, so no one adopts it", () => {
  const messages = store();
  messages.send({ ...draft, from: person("grace"), to: person("ada") });
  expect(adoptMessages(messages, "prof_a", 7)).toBe(0);
  expect(messages.get("msg_1")!.to).toEqual(person("ada"));
});

test("a lease with a profile is never reached by a caller without one, or by another account's", () => {
  const leases = new PresenceStore(() => 0);
  leases.put("ada", input, "prof_a");
  expect(leases.put("ada", input).ok).toBe(false);
  expect(leases.release("ada", input.task)).toBe("forbidden");
  expect(leases.put("ada", input, "prof_a").ok).toBe(true);
});

test("a login known before profiles, with no profile yet, gets one when it is looked up", () => {
  const kv = memoryKv();
  rememberUser(kv, { login: "Ada", userId: 7 });
  expect(profileOfAccount(kv, 7)).toBeUndefined();
  const id = profileOfLogin(kv, "ada");
  expect(id).toMatch(/^prof_/);
  expect(profileOfAccount(kv, 7)).toBe(id);
  expect(profileOfLogin(kv, "nobody")).toBeUndefined();
});
