import { describe, expect, test } from "bun:test";
import { MAX_PATH_LENGTH, unsafePath } from "@/backend/review-policy/path.ts";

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
  });

  test("flags Windows short names, case forms longer than one character, and default-ignorables (#148)", () => {
    const aliases = [
      "packag~1.jso",
      "GITHUB~1/workflows/evil.yml",
      "te\ufb06s/review-gate.test.ts",
      "Docker\ufb01le",
      "se\u00dfion.ts",
      "src/acce\u00df.ts",
      "src/\u0130ndex.ts",
      "a\ufe0fb",
      "a\u034fb",
      "a\u115fb",
    ];
    for (const path of aliases) expect(unsafePath(path)).toBe(true);
    for (const path of ["a~b/c.ts", "~/x", "src/caf\u00e9.ts", "src/\u00c5ngstr\u00f6m.ts"])
      expect(unsafePath(path)).toBe(false);
    expect(unsafePath("caf\u00e9.ts")).toBe(false);
    expect(unsafePath("x".repeat(MAX_PATH_LENGTH))).toBe(false);
  });
});
