import { describe, expect, test } from "bun:test";
import { type DiffInput, patchIdentityOf } from "@/core/verdict/diff-hash.ts";
import { parseDiff } from "@/core/verdict/diff-parse.ts";
import { VECTORS } from "./fixtures/verdict-diffs.ts";

const input = (diff: string | undefined, files = 1, extra: Partial<DiffInput> = {}): DiffInput => ({
  diff,
  changedFiles: files,
  maxFiles: 300,
  binaryShas: {},
  ...extra,
});

const binary = (path: string) =>
  `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\nBinary files a/${path} and b/${path} differ\n`;
const rename = (from: string, to: string) =>
  `diff --git a/${from} b/${to}\nsimilarity index 100%\nrename from ${from}\nrename to ${to}\n`;

describe("inherited property names", () => {
  for (const name of ["constructor", "__proto__", "toString"]) {
    test(`binary ${name} with no sha has no identity`, () => {
      expect(patchIdentityOf(input(binary(name)))).toBeUndefined();
    });
    test(`pure rename to ${name} with no mode has no identity`, () => {
      expect(patchIdentityOf(input(rename("old", name)))).toBeUndefined();
    });
  }
  test("a __proto__ sha set by defineProperty is read", () => {
    const shas = Object.defineProperty({}, "__proto__", { value: "abc", enumerable: true });
    expect(patchIdentityOf(input(binary("__proto__"), 1, { binaryShas: shas }))).toMatch(/^wbdiff-v1:/);
  });
});

describe("invalid UTF-8", () => {
  test("a replacement character gives no identity", () => {
    expect(patchIdentityOf(input(VECTORS.add!.diff.replace("+", "+\uFFFD"), 1))).toBeUndefined();
  });
  test("a lone surrogate gives no identity", () => {
    expect(patchIdentityOf(input(VECTORS.add!.diff.replace("+", "+\uD800"), 1))).toBeUndefined();
  });
});

describe("incomplete blocks", () => {
  const head = "diff --git a/f b/f\nindex 1111111..2222222 100644\n";
  test("index line only", () => expect(parseDiff(head)).toBeUndefined());
  test("no hunks", () => expect(parseDiff(`${head}--- a/f\n+++ b/f\n`)).toBeUndefined());
  test("hunk cut off", () => {
    expect(parseDiff(`${head}--- a/f\n+++ b/f\n@@ -1,9 +1,9 @@\n x\n`)).toBeUndefined();
  });
  test("hunk with extra lines", () => {
    expect(parseDiff(`${head}--- a/f\n+++ b/f\n@@ -1 +1 @@\n-a\n+b\n+c\n`)).toBeUndefined();
  });
  test("complete hunk parses", () => {
    expect(parseDiff(`${head}--- a/f\n+++ b/f\n@@ -1 +1 @@\n-a\n+b\n`)).toHaveLength(1);
  });
});

describe("quoted paths", () => {
  const q = '"b/\\303\\251"';
  test("binary change reads the decoded path", () => {
    const d = `diff --git "a/\\303\\251" ${q}\nindex 1111111..2222222 100644\nBinary files "a/\\303\\251" and ${q} differ\n`;
    expect(parseDiff(d)?.[0]?.newPath).toBe("é");
    expect(patchIdentityOf(input(d, 1, { binaryShas: { é: "abc" } }))).toMatch(/^wbdiff-v1:/);
  });
  test("mode-only change reads the path from the diff line", () => {
    const d = `diff --git "a/\\303\\251" ${q}\nold mode 100644\nnew mode 100755\n`;
    expect(parseDiff(d)?.[0]?.newPath).toBe("é");
  });
  test("pure rename with quoted names", () => {
    const d = `diff --git "a/\\303\\251" b/x\nsimilarity index 100%\nrename from "\\303\\251"\nrename to x\n`;
    const b = parseDiff(d)?.[0];
    expect([b?.oldPath, b?.newPath]).toEqual(["é", "x"]);
  });
  test("a bad escape is refused", () => {
    expect(parseDiff(`diff --git "a/\\q" "b/\\q"\nold mode 100644\nnew mode 100755\n`)).toBeUndefined();
  });
});

describe("collisions", () => {
  test("text shifted between a rename's old and new path differs", () => {
    const m = { ab: "100644", c: "100644", a: "100644", bc: "100644" };
    expect(patchIdentityOf(input(rename("ab", "c"), 1, { modes: m }))).not.toBe(
      patchIdentityOf(input(rename("a", "bc"), 1, { modes: m })),
    );
  });
});

describe("multi-file diffs", () => {
  test("content that looks like a diff line stays inside its block", () => {
    const add = (p: string, body: string) =>
      `diff --git a/${p} b/${p}\nnew file mode 100644\n--- /dev/null\n+++ b/${p}\n@@ -0,0 +1 @@\n${body}\n`;
    const d = add("a", "+diff --git a/x b/x") + add("b", "+two");
    expect(parseDiff(d)).toHaveLength(2);
    expect(patchIdentityOf(input(d, 2))).toMatch(/^wbdiff-v1:/);
  });
});
