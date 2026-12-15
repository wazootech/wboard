import { expect, test } from "bun:test";
import { loginWithin } from "@/commands/login-within.ts";

test("resolves to the login, with no warning", async () => {
  const warnings: string[] = [];
  expect(
    await loginWithin(
      async () => "ada",
      50,
      (m) => warnings.push(m),
    ),
  ).toBe("ada");
  expect(warnings).toEqual([]);
});

test("on a timeout resolves to an empty login and warns", async () => {
  const warnings: string[] = [];
  const hang = () => new Promise<string>(() => {});
  expect(await loginWithin(hang, 10, (m) => warnings.push(m))).toBe("");
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("timed out");
});

test("on a rejection resolves to an empty login and warns", async () => {
  const warnings: string[] = [];
  const fail = () => Promise.reject(new Error("bad token"));
  expect(await loginWithin(fail, 50, (m) => warnings.push(m))).toBe("");
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("bad token");
});

test("clears its timer, so a quick login does not wait out the timeout", async () => {
  const cleared: unknown[] = [];
  const original = globalThis.clearTimeout;
  globalThis.clearTimeout = ((t: Parameters<typeof clearTimeout>[0]) => {
    cleared.push(t);
    original(t);
  }) as typeof clearTimeout;
  try {
    await loginWithin(
      async () => "ada",
      60_000,
      () => {},
    );
  } finally {
    globalThis.clearTimeout = original;
  }
  expect(cleared).toHaveLength(1);
});
