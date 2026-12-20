import { describe, expect, test } from "bun:test";
import { type DiffInput, patchIdentityOf } from "@/core/verdict/diff-hash.ts";
import { parseDiff } from "@/core/verdict/diff-parse.ts";
import { namesOf, quotedPrefix, tokenOf } from "@/core/verdict/diff-path.ts";

const input = (diff: string, extra: Partial<DiffInput> = {}): DiffInput => ({
  diff,
  changedFiles: 1,
  maxFiles: 300,
  binaryShas: {},
  ...extra,
});

const EDIT = "@@ -1 +1 @@\n-a\n+b\n";

describe("a rename or copy with one of its two names (#417)", () => {
  test("rename from alone, rename to alone, copy from alone and copy to alone give no block", () => {
    const one = (line: string, from: string, to: string) =>
      `diff --git a/${from} b/${to}\n${line}\n--- a/${from}\n+++ b/${to}\n${EDIT}`;
    expect(parseDiff(one("rename from x", "x", "y"))).toBeUndefined();
    expect(parseDiff(one("rename to y", "x", "y"))).toBeUndefined();
    expect(parseDiff(one("copy from x", "x", "y"))).toBeUndefined();
    expect(parseDiff(one("copy to y", "x", "y"))).toBeUndefined();
    expect(parseDiff(one("rename from x\nrename to y", "x", "y"))).toHaveLength(1);
    expect(parseDiff(one("copy from x\ncopy to y", "x", "y"))).toHaveLength(1);
  });
});

describe("a mode change with only one mode (#417)", () => {
  const mode = (line: string) => `diff --git a/run.sh b/run.sh\n${line}\n`;
  test("old mode alone and new mode alone give no identity; both give one", () => {
    expect(patchIdentityOf(input(mode("old mode 100644")))).toBeUndefined();
    expect(patchIdentityOf(input(mode("new mode 100755")))).toBeUndefined();
    expect(patchIdentityOf(input(mode("old mode 100644\nnew mode 100755")))).toMatch(/^wbdiff-v1:/);
  });
});

describe("a mode line with content changes (#425)", () => {
  const body = (modes: string, index = "index 1111111..2222222") =>
    `diff --git a/run.sh b/run.sh\n${modes}${index}\n--- a/run.sh\n+++ b/run.sh\n${EDIT}`;

  test("one mode line alone gives no identity, even with content changes", () => {
    expect(patchIdentityOf(input(body("new mode 100755\n")))).toBeUndefined();
    expect(patchIdentityOf(input(body("old mode 100644\n", "index 1111111..2222222 100644")))).toBeUndefined();
  });

  test("both modes, and none, still give an identity", () => {
    const both = patchIdentityOf(input(body("old mode 100644\nnew mode 100755\n")));
    const none = patchIdentityOf(input(body("", "index 1111111..2222222 100644")));
    expect(both).toBe("wbdiff-v1:sha256:f5ea4a45cf6c0c3f0a4e84e21fabfb049ce5e1505e6afa7f2f23df21826730f9");
    expect(none).toBe("wbdiff-v1:sha256:53a15b05b1fe6a5e9f3d73cf8add6f530a53d8827a7052d158ce14a4593055bc");
  });
});

describe("quoted paths (#417)", () => {
  test("an escaped tab, an octal byte and the rest after the quote are decoded", () => {
    expect(quotedPrefix('"a\\tb" rest')).toEqual({ value: "a\tb", rest: " rest" });
    expect(quotedPrefix('"\\101\\303\\251"')).toEqual({ value: "Aé", rest: "" });
    expect(quotedPrefix('"\\\\ \\""')).toEqual({ value: '\\ "', rest: "" });
  });

  test("an invalid escape, an octal past one byte, bad UTF-8 and no closing quote are refused", () => {
    for (const bad of ['"a\\qb"', '"\\400"', '"\\377"', '"abc', '"a\\']) expect(quotedPrefix(bad)).toBeUndefined();
  });

  test("a whole token is plain or quoted with nothing after it", () => {
    expect(tokenOf("plain")).toBe("plain");
    expect(tokenOf('"x\\ty"')).toBe("x\ty");
    expect(tokenOf('"x" y')).toBeUndefined();
    expect(tokenOf('"x\\q"')).toBeUndefined();
  });

  test("a quoted second path after a plain first one, and the reverse", () => {
    expect(namesOf('a/x "b/x"')).toBe("x");
    expect(namesOf('a/x "b/y"')).toBeUndefined();
    expect(namesOf('"a/x\\ty" b/x\ty')).toBe("x\ty");
    expect(namesOf('"a/x"b/x')).toBeUndefined();
    expect(namesOf('a/x "c/x"')).toBeUndefined();
  });

  test("a quoted --- and +++ path reads its decoded name; a bad one is refused", () => {
    const block = (path: string) =>
      `diff --git a/x b/x\nindex 1111111..2222222 100644\n--- ${path}\n+++ ${path}\n${EDIT}`;
    expect(parseDiff(block('"a/x\\ty"'))).toBeUndefined();
    const same = (p: string) =>
      `diff --git "a/${p}" "b/${p}"\nindex 1111111..2222222 100644\n--- "a/${p}"\n+++ "b/${p}"\n${EDIT}`;
    expect(parseDiff(same("x\\ty"))?.[0]?.newPath).toBe("x\ty");
    expect(parseDiff(same("\\303\\251"))?.[0]?.newPath).toBe("é");
    expect(parseDiff(same("\\q"))).toBeUndefined();
    expect(parseDiff(same("x").replace('+++ "b/x"', '+++ "b/x"junk'))).toBeUndefined();
  });
});
