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
  expect(kv.get(profileKey(old.id))).toMatchObject({ github: { accountId: 7, login: "ada-l" } });
});

test("a login that may be stale does not overwrite the stored one", () => {
  const kv = memoryKv();
  const first = profileFor(kv, { login: "ada", userId: 7 });
  profileFor(kv, { login: "ada-l", userId: 7 });
  const stale = profileFor(kv, { login: "ada", userId: 7 }, Date.now, { refreshLogin: false });
  expect(stale.github.login).toBe("ada-l");
  expect(kv.get(profileKey(first.id))).toMatchObject({ github: { login: "ada-l" } });
  const other = profileFor(kv, { login: "bo", userId: 9 }, Date.now, { refreshLogin: false });
  expect(other.github).toMatchObject({ accountId: 9, login: "bo" });
});

test("a linked ID whose profile record is missing is rebuilt under the same ID", () => {
  const kv = memoryKv();
  const first = profileFor(kv, { login: "ada", userId: 7 }, () => 100);
  kv.map.delete(profileKey(first.id));
  const rebuilt = profileFor(kv, { login: "ada", userId: 7 }, () => 200);
  expect(rebuilt.id).toBe(first.id);
  expect(rebuilt.github).toEqual({ accountId: 7, login: "ada", linkedAt: 200 });
  expect(kv.get(githubProfileKey(7))).toBe(first.id);
  expect(kv.get(profileKey(first.id))).toEqual(rebuilt);
});

test("no profile record keys a person on a login", () => {
  const kv = memoryKv();
  const p = profileFor(kv, { login: "ada", userId: 7 });
  expect([...kv.map.keys()].sort()).toEqual([githubProfileKey(7), profileKey(p.id)].sort());
});
