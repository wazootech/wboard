import { expect, test } from "bun:test";
import type { MessageRecord } from "@/core/message.ts";
import { PresenceStore } from "@/presence/store.ts";
import { adoptMessages } from "@/worker/message-adopt.ts";
import { MessageStore } from "@/worker/messages.ts";
import { profileFor } from "@/worker/profile.ts";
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

test("adopt rewrites a person's account ID owners and login addresses to their profile, once readable under it", () => {
  let n = 0;
  const store = new MessageStore(
    memorySql(),
    () => 1,
    () => `msg_${++n}`,
  );
  const draft = { kind: "note", body: "hi", idempotencyKey: "k" };
  const person = (id: string) => ({ kind: "person" as const, id });
  store.send({ ...draft, from: person("grace"), to: person("ada") }, { from: [3], to: [7] });
  store.send({ ...draft, idempotencyKey: "k2", from: person("grace"), to: person("cy") }, { from: [3], to: [9] });
  expect(adoptMessages(store, "prof_a", 7, "Ada")).toBe(1);
  const [first, second] = [store.get("msg_1"), store.get("msg_2")] as MessageRecord[];
  expect(first.to).toEqual(person("prof_a"));
  expect(first.owners).toEqual({ from: [3], to: ["prof_a"] });
  expect(second.to).toEqual(person("cy"));
  expect(store.inbox([person("prof_a")]).map((message) => message.id)).toEqual(["msg_1"]);
  expect(store.inbox([person("ada")])).toEqual([]);
  expect(adoptMessages(store, "prof_a", 7, "Ada")).toBe(0);
});
