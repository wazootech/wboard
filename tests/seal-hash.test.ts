import { describe, expect, test } from "bun:test";
import { authoredPathsHash, contentHashOf } from "@/core/seal/hash.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";

function reversed<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).reverse()) as T;
}

describe("authoredPathsHash", () => {
  test("ignores order and duplicates", () => {
    expect(authoredPathsHash(["b", "a", "a"])).toBe(authoredPathsHash(["a", "b"]));
  });
  test("a changed path changes it", () => {
    expect(authoredPathsHash(["a", "b"])).not.toBe(authoredPathsHash(["a", "c"]));
  });
});

describe("contentHashOf", () => {
  const two = (paths: string[]) => seal({ scopes: [scope({ authoredPaths: paths })] });
  test("path order does not matter, a changed path does", () => {
    expect(contentHashOf(two(["b", "a"]))).toBe(contentHashOf(two(["a", "b"])));
    expect(contentHashOf(two(["a", "b"]))).not.toBe(contentHashOf(two(["a", "c"])));
  });
  test("id and contentHash are not inputs", () => {
    expect(contentHashOf(seal({ id: "seal_9", contentHash: "y" }))).toBe(contentHashOf(seal()));
  });
  test("key order does not matter", () => {
    const s = seal();
    const flipped = { ...reversed(s), scopes: s.scopes.map(reversed) };
    expect(contentHashOf(flipped)).toBe(contentHashOf(s));
  });
  test("baselineRef is audit only", () => {
    const withBaseline = seal({ scopes: [scope({ baselineRef: "abc" })] });
    expect(contentHashOf(withBaseline)).toBe(contentHashOf(seal()));
  });
  test("another field changes it", () => {
    expect(contentHashOf(seal({ capturedAt: 2 }))).not.toBe(contentHashOf(seal()));
  });
});
