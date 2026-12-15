import { describe, expect, test } from "bun:test";
import { DEFAULT_ALWAYS_HUMAN } from "@/backend/review-policy/defaults.ts";
import { compileGlob, MAX_PATH_LENGTH, matchesGlob, normaliseGlob, unsafePath } from "@/backend/review-policy/glob.ts";

describe("globs", () => {
  test("** spans folders, * and ? stay within one, and a glob covers what is below it", () => {
    expect(matchesGlob(".github/workflows/ci.yml", ".github/**")).toBe(true);
    expect(matchesGlob("src/a.ts", "src/?.ts")).toBe(true);
    expect(matchesGlob("src/hosted/a.ts", "src/*.ts")).toBe(false);
    expect(matchesGlob("docs/a/b.md", "docs")).toBe(true);
    expect(matchesGlob("docsx/a.md", "docs")).toBe(false);
    expect(matchesGlob("x/src/a.ts", "src")).toBe(false);
    expect(matchesGlob("srcXa.ts", "src.a.ts")).toBe(false);
    expect(matchesGlob("AGENTS.md", "**/agents.md")).toBe(true);
    expect(matchesGlob("a/x/b/c.ts", "**/x/**/c.ts")).toBe(true);
    expect(matchesGlob("a/c.ts", "a/**/c.ts")).toBe(true);
    expect(matchesGlob("a", "a/**/c.ts")).toBe(false);
    expect(matchesGlob("src", "*")).toBe(true);
    expect(matchesGlob("a*b", "a?b")).toBe(true);
    expect(matchesGlob("ab", "a?b")).toBe(false);
    expect(matchesGlob("xbc", "abc")).toBe(false);
    expect(matchesGlob("abc", "c")).toBe(false);
    expect(matchesGlob("abxc", "a*c")).toBe(true);
  });

  test("? never crosses a folder", () => {
    expect(matchesGlob("src/a.ts", "src?a.ts")).toBe(false);
    expect(matchesGlob("a/b", "a?b")).toBe(false);
  });

  test("normalises spellings people use, and refuses forms it cannot honour", () => {
    expect(["./x/**", "/x/**", "x/", "x", " x/**/**/ "].map(normaliseGlob)).toEqual(["x/**", "x/**", "x", "x", "x/**"]);
    expect(normaliseGlob("a/**/**/b")).toBe("a/**/b");
    expect(["a/**/**/**/b", "././x", "x//", "*a*a*a*a*a*a*a*a"].map(normaliseGlob)).toEqual([
      "a/**/b",
      "x",
      "x",
      "*a*a*a*a*a*a*a*a",
    ]);
    for (const glob of ["a/..", "..", "a/."]) expect(normaliseGlob(glob)).toBeUndefined();
    for (const glob of ["", " ", "/", "{a,b}", "[ab]", "!x", "a\\b", "../x", "a/./b", 3, undefined])
      expect(normaliseGlob(glob)).toBeUndefined();
    expect(matchesGlob("anything.ts", "{a,b}")).toBe(true);
    expect(compileGlob(null)("anything.ts")).toBe(true);
  });
});

describe("globs (#145)", () => {
  test("a bare folder path matches its folder glob", () => {
    for (const path of [".github", "scripts", ".claude", ".husky"])
      expect(DEFAULT_ALWAYS_HUMAN.some((glob) => matchesGlob(path, glob))).toBe(true);
    expect(matchesGlob("src", "src/**")).toBe(true);
  });

  test("x//y, a|b, ** inside a segment, and over-long or many-star globs match every path", () => {
    for (const glob of ["x//y", "a|b", "src/**a", "a**", "*a*a*a*a*a*a*a*a*b", "a".repeat(121)]) {
      expect(normaliseGlob(glob)).toBeUndefined();
      expect(matchesGlob("src/core/board.ts", glob)).toBe(true);
    }
  });

  test("a glob with many stars stays fast on a long path", () => {
    const start = performance.now();
    const long = "a".repeat(4000);
    expect(matchesGlob(long, "*a*a*a*a*a*a*b")).toBe(false);
    expect(matchesGlob(`${"a/".repeat(1000)}a`, "**/*a*/**/*a/b")).toBe(false);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  test("? is one Unicode character, and case folds like a case-insensitive file system", () => {
    expect(matchesGlob("a😀b", "a?b")).toBe(true);
    expect(matchesGlob("ſecret.ts", "**/*secret*")).toBe(true);
    expect(matchesGlob("\u212Aey.ts", "**/*key*")).toBe(true);
    expect(matchesGlob("CAFÉ/x", "café")).toBe(true);
    expect(matchesGlob("caf\u00e9", "cafe\u0301")).toBe(true);
  });
});

describe("unsafePath", () => {
  test("flags paths a glob might not see as written", () => {
    for (const path of ["", "/a", "a/../b", "./a", "a//b", "a\\b", undefined, "a/", "a/..", "..", "a/."])
      expect(unsafePath(path)).toBe(true);
    expect(unsafePath(".github/x.yml")).toBe(false);
    expect(unsafePath("a..b/c")).toBe(false);
  });

  test("flags paths a Windows or macOS checkout could fold onto another file (#145)", () => {
    const aliases = [
      "package.json.",
      "scripts /x.ts",
      "package.json::$DATA",
      "a:b",
      "package.json\u200b",
      "a\u00adb",
      "\u0085package.json",
      "a\u0005b",
      "a\u009fb",
      "a\u007fb",
      "cafe\u0301.ts",
      "a\u2028b",
      "x".repeat(MAX_PATH_LENGTH + 1),
    ];
    for (const path of aliases) expect(unsafePath(path)).toBe(true);
    expect(unsafePath("caf\u00e9.ts")).toBe(false);
    expect(unsafePath("x".repeat(MAX_PATH_LENGTH))).toBe(false);
  });
});
