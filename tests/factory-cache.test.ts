import { expect, test } from "bun:test";
import { cachedFactory, FACTORY_TTL_MS } from "@/hosted/factory-cache.ts";

test("a read is reused for 60 seconds per person and repository, never across people", async () => {
  let calls = 0;
  let t = 0;
  const read = async () => {
    calls++;
    return { found: false } as const;
  };
  const a = cachedFactory("token-a", read, () => t);
  const b = cachedFactory("token-b", read, () => t);
  await a("o/r");
  await a("o/r");
  expect(calls).toBe(1);
  await b("o/r");
  await a("o/other");
  expect(calls).toBe(3);
  t = FACTORY_TTL_MS;
  await a("o/r");
  expect(calls).toBe(4);
});

test("a failed read is not kept", async () => {
  let calls = 0;
  const a = cachedFactory("token-c", async () => {
    calls++;
    throw new Error("down");
  });
  await expect(a("o/r")).rejects.toThrow();
  await expect(a("o/r")).rejects.toThrow();
  expect(calls).toBe(2);
});
