import { describe, expect, test } from "bun:test";
import { diffFiles } from "@/backend/review-policy/modes.ts";
import { parseDiff } from "@/core/verdict/diff-parse.ts";
import { MODIFY, VECTORS } from "./fixtures/verdict-diffs.ts";

describe("parseDiff", () => {
  test("agrees with diffFiles on the block count of every vector", () => {
    for (const [name, v] of Object.entries(VECTORS)) {
      expect(parseDiff(v.diff, v.modes)?.length, name).toBe(diffFiles(v.diff).length);
    }
  });

  test("reads paths, change, and modes", () => {
    const [b] = parseDiff(VECTORS.renameWithEdits!.diff)!;
    expect(b).toMatchObject({
      oldPath: "x.ts",
      newPath: "y.ts",
      change: "renamed",
      oldMode: "100644",
      newMode: "100644",
    });
    expect(parseDiff(VECTORS.add!.diff)![0]).toMatchObject({
      oldPath: "/dev/null",
      newPath: "n.txt",
      change: "added",
      oldMode: "",
    });
    expect(parseDiff(VECTORS.modeOnly!.diff)![0]).toMatchObject({
      change: "mode",
      oldMode: "100644",
      newMode: "100755",
    });
    expect(parseDiff(VECTORS.binary!.diff)![0]?.binary).toBe(true);
  });

  test("a pure rename has no mode without modes", () => {
    expect(parseDiff(VECTORS.pureRename!.diff)![0]?.newMode).toBeUndefined();
    expect(parseDiff(VECTORS.pureRename!.diff, { "y.ts": "100644" })![0]?.newMode).toBe("100644");
  });

  test("keeps context lines, CR, and one boundary per hunk", () => {
    const lines = parseDiff(VECTORS.crlf!.diff)![0]!.lines;
    expect(lines).toEqual([{ boundary: true }, { text: " a\r" }, { text: "-b\r" }, { text: "+c\r" }]);
    expect(parseDiff(MODIFY)![0]!.lines).toHaveLength(7);
  });

  test("returns undefined for text it cannot parse", () => {
    expect(parseDiff("garbage\n")).toBeUndefined();
    expect(parseDiff("diff --git a/x b/y\nwhat is this\n")).toBeUndefined();
  });
});
