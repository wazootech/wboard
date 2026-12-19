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
    expect(patchIdentityOf(input(VECTORS.add!.diff.replace(/\n\+(?!\+)/, "\n+\uFFFD"), 1))).toBeUndefined();
  });
  test("a lone surrogate gives no identity", () => {
    expect(patchIdentityOf(input(VECTORS.add!.diff.replace(/\n\+(?!\+)/, "\n+\uD800"), 1))).toBeUndefined();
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

describe("hunkless blocks whose content is not shown", () => {
  const add = (id: string) => `diff --git a/f b/f\nnew file mode 100644\nindex 0000000..${id}\n`;
  const del = (id: string) => `diff --git a/f b/f\ndeleted file mode 100644\nindex ${id}..0000000\n`;
  test("an add with a non-empty blob id has no identity", () => {
    expect(parseDiff(add("1234567"))).toBeUndefined();
    expect(parseDiff(add("7654321"))).toBeUndefined();
  });
  test("an empty add and an empty delete get an identity", () => {
    expect(patchIdentityOf(input(add("e69de29")))).toMatch(/^wbdiff-v1:/);
    expect(patchIdentityOf(input(del("e69de29")))).toMatch(/^wbdiff-v1:/);
  });
  test("a delete with a non-empty blob id has no identity", () => {
    expect(parseDiff(del("1234567"))).toBeUndefined();
  });
  test("a mode change whose blob changed has no identity", () => {
    const d = "diff --git a/f b/f\nold mode 100644\nnew mode 100755\nindex 1111111..2222222\n";
    expect(parseDiff(d)).toBeUndefined();
    expect(parseDiff(d.replace("2222222", "1111111"))?.[0]?.change).toBe("mode");
  });
  test("a rename below 100% with no hunks has no identity", () => {
    const r = (pct: number) =>
      `diff --git a/a b/b\nsimilarity index ${pct}%\nrename from a\nrename to b\nindex 1111111..1111111\n`;
    expect(parseDiff(r(80))).toBeUndefined();
    expect(parseDiff(r(100))).toHaveLength(1);
  });
  test("GIT binary patch has no identity", () => {
    const d = "diff --git a/f b/f\nindex 1111111..2222222 100644\nGIT binary patch\nliteral 1\nIc0\n";
    expect(parseDiff(d)).toBeUndefined();
  });
  test("an empty hunk header does not hide missing content", () => {
    const h = "@@ -0,0 +0,0 @@\n";
    expect(parseDiff(add("1234567") + h)).toBeUndefined();
    expect(parseDiff(`diff --git a/f b/f\nindex 1111111..2222222 100644\n--- a/f\n+++ b/f\n${h}`)).toBeUndefined();
  });
  test("hunks on a binary block have no identity", () => {
    expect(parseDiff(`${binary("f")}@@ -1 +1 @@\n-a\n+b\n`)).toBeUndefined();
  });
});

describe("strict headers", () => {
  const base = "diff --git a/f b/f\nindex 1111111..2222222 100644\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n-a\n+b\n";
  const swap = (from: string, to: string) => parseDiff(base.replace(from, to));
  test("a diff cut inside its last line has no identity", () => {
    expect(patchIdentityOf(input(base.slice(0, -1)))).toBeUndefined();
    expect(patchIdentityOf(input(base))).toMatch(/^wbdiff-v1:/);
  });
  test("repeated or contradictory headers are refused", () => {
    expect(swap("--- a/f", "index 3333333..4444444 100644\n--- a/f")).toBeUndefined();
    expect(swap("--- a/f", "new file mode 100644\ndeleted file mode 100644\n--- a/f")).toBeUndefined();
    expect(swap("--- a/f", "--- a/g")).toBeUndefined();
  });
  test("junk after the closing @@ is refused", () => {
    expect(swap("@@ -1 +1 @@", "@@ -1 +1 @@junk")).toBeUndefined();
    expect(swap("@@ -1 +1 @@", "@@ -1 +1 @@ section")).toHaveLength(1);
  });
  test("an LF diff converted to CRLF is refused", () => {
    expect(parseDiff(base.replaceAll("\n", "\r\n"))).toBeUndefined();
  });
  test("a malformed mode in modes gives no identity", () => {
    expect(patchIdentityOf(input(rename("a", "b"), 1, { modes: { b: "zzz" } }))).toBeUndefined();
  });
});

describe("binary files by old and new path", () => {
  const mod = binary("f");
  const del =
    "diff --git a/f b/f\ndeleted file mode 100644\nindex 1111111..0000000\nBinary files a/f and /dev/null differ\n";
  test("a modified binary is keyed by its new path", () => {
    expect(patchIdentityOf(input(mod, 1, { binaryShas: { f: "aa" } }))).not.toBe(
      patchIdentityOf(input(mod, 1, { binaryShas: { f: "bb" } })),
    );
  });
  test("a deleted binary is keyed by its old path", () => {
    expect(patchIdentityOf(input(del, 1, { binaryShas: { f: "aa" } }))).toMatch(/^wbdiff-v1:/);
    expect(patchIdentityOf(input(del))).toBeUndefined();
  });
});

describe("two hunks", () => {
  const head = "diff --git a/f b/f\nindex 1111111..2222222 100644\n--- a/f\n+++ b/f\n";
  const two = `${head}@@ -1 +1 @@\n-a\n+b\n@@ -9 +9 @@\n-c\n+d\n`;
  const one = `${head}@@ -1,2 +1,2 @@\n-a\n+b\n-c\n+d\n`;
  test("a boundary token separates hunks", () => {
    expect(parseDiff(two)?.[0]?.lines.filter((l) => l.boundary)).toHaveLength(2);
    expect(patchIdentityOf(input(two))).toMatch(/^wbdiff-v1:/);
  });
  test("the same lines in one hunk hash differently", () => {
    expect(patchIdentityOf(input(two))).not.toBe(patchIdentityOf(input(one)));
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
