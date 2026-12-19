import { describe, expect, test } from "bun:test";
import { authoredPathsHash, contentHashOf } from "@/core/seal/hash.ts";
import { scope, seal } from "./seal-rollup.test.ts";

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
  test("another field changes it", () => {
    expect(contentHashOf(seal({ capturedAt: 2 }))).not.toBe(contentHashOf(seal()));
  });
});
