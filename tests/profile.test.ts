import { expect, test } from "bun:test";
import { githubProfileKey, profileKey } from "@/core/profile.ts";
import { profileFor } from "@/worker/profile.ts";
import { memoryKv } from "./fixtures/memory-kv.ts";

test("the first verified identity mints a profile, once", () => {
  const kv = memoryKv();
  const first = profileFor(kv, { login: "ada", userId: 7 }, () => 100);
  expect(first.id).toMatch(/^prof_[0-9a-f-]{36}$/);
  expect(first.github).toEqual({ accountId: 7, login: "ada", linkedAt: 100 });
  expect(first.createdAt).toBe(100);
  expect(profileFor(kv, { login: "ada", userId: 7 }, () => 200)).toEqual(first);
  expect(kv.get(githubProfileKey(7))).toBe(first.id);
  expect(kv.get(profileKey(first.id))).toEqual(first);
});

test("the same account ID keeps its profile after a login rename", () => {
  const kv = memoryKv();
  const before = profileFor(kv, { login: "ada", userId: 7 }, () => 100);
  const after = profileFor(kv, { login: "ada-l", userId: 7 }, () => 200);
  expect(after.id).toBe(before.id);
  expect(after.github).toEqual({ accountId: 7, login: "ada-l", linkedAt: 100 });
  expect(kv.get(profileKey(before.id))).toEqual(after);
});

test("a login renamed and taken by another account gets that account a new profile", () => {
  const kv = memoryKv();
  const old = profileFor(kv, { login: "ada", userId: 7 });
  profileFor(kv, { login: "ada-l", userId: 7 });
  const taker = profileFor(kv, { login: "ada", userId: 8 });
  expect(taker.id).not.toBe(old.id);
  expect(taker.github.accountId).toBe(8);
  expect(profileFor(kv, { login: "ada-l", userId: 7 }).id).toBe(old.id);
});

test("no profile record keys a person on a login", () => {
  const kv = memoryKv();
  profileFor(kv, { login: "ada", userId: 7 });
  expect([...kv.map.keys()].filter((k) => k.includes("ada"))).toEqual([]);
});
