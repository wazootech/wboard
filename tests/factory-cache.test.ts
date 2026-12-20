import { expect, test } from "bun:test";
import { cachedFactory, FACTORY_TTL_MS } from "@/hosted/factory-cache.ts";
import type { FactoryRead } from "@/github/factory-read.ts";
import { keyedCache } from "@/web/cache.ts";

const fresh = (now: () => number = () => 0) => keyedCache<FactoryRead>(FACTORY_TTL_MS, now);

test("a read is reused for 60 seconds per person and repository, never across people", async () => {
  let calls = 0;
  let t = 0;
  const read = async () => {
    calls++;
    return { found: false } as const;
  };
  const cache = fresh(() => t);
  const a = cachedFactory("token-a", read, cache);
  const b = cachedFactory("token-b", read, cache);
  await a("o/r");
  await a("o/r");
  expect(calls).toBe(1);
  await b("o/r");
  await a("o/other");
  expect(calls).toBe(3);
  t = FACTORY_TTL_MS + 1;
  await a("o/r");
  expect(calls).toBe(4);
});

test("a failed read is not kept", async () => {
  let calls = 0;
  const a = cachedFactory(
    "token-c",
    async () => {
      calls++;
      throw new Error("down");
    },
    fresh(),
  );
  await expect(a("o/r")).rejects.toThrow();
  await expect(a("o/r")).rejects.toThrow();
  expect(calls).toBe(2);
});

test("overlapping calls each run their own read", async () => {
  let calls = 0;
  const a = cachedFactory(
    "token-d",
    async () => {
      calls++;
      return { found: false } as const;
    },
    fresh(),
  );
  await Promise.all([a("o/r"), a("o/r")]);
  expect(calls).toBe(2);
});
