import { describe, expect, test } from "bun:test";
import { keyedCache } from "@/web/cache.ts";

describe("keyedCache", () => {
  test("keeps a settled value for its lifetime, then fetches again", async () => {
    let clock = 0;
    let calls = 0;
    const cache = keyedCache<number>(100, () => clock);
    const source = async () => ++calls;
    expect(await cache("k", source)).toBe(1);
    expect(await cache("k", source)).toBe(1);
    clock = 101;
    expect(await cache("k", source)).toBe(2);
  });
  test("never hands a fetch in flight to a second caller", async () => {
    let release: (value: number) => void = () => {};
    const cache = keyedCache<number>(1000);
    const first = cache("k", () => new Promise<number>((resolve) => (release = resolve)));
    // A Worker can't settle another request's promise, so the second caller must fetch on its own.
    expect(await cache("k", async () => 2)).toBe(2);
    release(1);
    expect(await first).toBe(1);
  });
  test("does not keep a failed fetch", async () => {
    const cache = keyedCache<number>(1000);
    await expect(cache("k", async () => Promise.reject(new Error("down")))).rejects.toThrow("down");
    expect(await cache("k", async () => 3)).toBe(3);
  });
});
