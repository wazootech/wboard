import { describe, expect, test } from "bun:test";
import { type DiffInput, PATCH_PREFIX, patchIdentityOf } from "@/core/verdict/diff-hash.ts";
import { syncHashOf } from "@/core/verdict/sync-hash.ts";
import { MODIFY, VECTORS } from "./fixtures/verdict-diffs.ts";

const input = (diff: string | undefined, files = 1, extra: Partial<DiffInput> = {}): DiffInput => ({
  diff,
  changedFiles: files,
  maxFiles: 300,
  binaryShas: {},
  ...extra,
});

/** GOLDEN pins each vector's identity. */
const GOLDEN: Record<string, string> = {
  add: "wbdiff-v1:sha256:b48546449342ac5fe932f33f38a543003bea54657b1d3dc3cfffe7d7a0fe215d",
  delete: "wbdiff-v1:sha256:087386440b2edba191b6960cf888af582021d1e78781a09211e132c5bd845eff",
  renameWithEdits: "wbdiff-v1:sha256:2610e0513ca7b46cf2710753037e7e2b9893437111c2ae27407c37b9f53724cc",
  pureRename: "wbdiff-v1:sha256:6017be90e07c84efd37137483e2efc3b5ede2c8a40d2375ca0e259afea96d5c4",
  copy: "wbdiff-v1:sha256:f85ad371dd8d973b5c964ad8b1cda9cacac7e79365b790dca96804c69a63ba0c",
  modeOnly: "wbdiff-v1:sha256:c5f2ce3b94bcbde784bc4d3abd83420352c6609c824de01a70f24ac20d8e14a2",
  binary: "wbdiff-v1:sha256:98f06379a1a58e3be3e7c975a7b0b7947a295611c184bd146f8ee04251a0a62e",
  crlf: "wbdiff-v1:sha256:e2fa90334a8a55a4f3236308aa86dc553442f6c1a2a9d0f4dff65b25a93c89e8",
  noNewline: "wbdiff-v1:sha256:8da3c564af6b728c7952e954e12a8591d5c284ecf7105f394f46f6575f8acd40",
  symlink: "wbdiff-v1:sha256:1c1273d3986ad6a87a9e8809a4749877d3b990e8f98e9dfe8e247c221e83ee58",
};

describe("golden vectors", () => {
  for (const [name, v] of Object.entries(VECTORS)) {
    test(name, () => {
      const id = patchIdentityOf(input(v.diff, v.files, { binaryShas: v.binaryShas, modes: v.modes }));
      expect(id).toMatch(/^wbdiff-v1:sha256:[0-9a-f]{64}$/);
      expect(id).toBe(GOLDEN[name]);
    });
  }
});

describe("what changes the hash", () => {
  const base = patchIdentityOf(input(MODIFY));
  test("a shifted base (offsets and index differ) keeps it", () => {
    const shifted = MODIFY.replace("@@ -1,5 +1,5 @@", "@@ -11,5 +21,5 @@").replace(
      "1111111..2222222",
      "aaaaaaa..bbbbbbb",
    );
    expect(patchIdentityOf(input(shifted))).toBe(base);
  });
  test("a changed + line changes it", () => {
    expect(patchIdentityOf(input(MODIFY.replace("+THREE", "+Three")))).not.toBe(base);
  });
  test("a changed context line changes it", () => {
    expect(patchIdentityOf(input(MODIFY.replace(" four", " FOUR")))).not.toBe(base);
  });
  test("an added line moved to another place changes it", () => {
    const a = "diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -1,2 +1,3 @@\n+new\n x\n y\n";
    const b = "diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -1,2 +1,3 @@\n x\n+new\n y\n";
    expect(patchIdentityOf(input(a))).not.toBe(patchIdentityOf(input(b)));
  });
  test("block order does not matter", () => {
    const a = VECTORS.add!.diff;
    const b = VECTORS.delete!.diff;
    expect(patchIdentityOf(input(a + b, 2))).toBe(patchIdentityOf(input(b + a, 2)));
  });
  test("a path ending in :3 does not collide with length-prefix look-alikes", () => {
    const mk = (path: string, line: string) =>
      `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n${line}\n`;
    expect(patchIdentityOf(input(mk("a:3", "+b")))).not.toBe(patchIdentityOf(input(mk("a", "+3:b"))));
    expect(patchIdentityOf(input(mk("f", "+1:x")))).not.toBe(patchIdentityOf(input(mk("f", "+x"))));
  });
});

describe("no identity", () => {
  const v = VECTORS.add!;
  test("diff undefined", () => expect(patchIdentityOf(input(undefined))).toBeUndefined());
  test("count mismatch", () => expect(patchIdentityOf(input(v.diff, 2))).toBeUndefined());
  test("over maxFiles", () => expect(patchIdentityOf(input(v.diff, 1, { maxFiles: 0 }))).toBeUndefined());
  test("no mode", () => expect(patchIdentityOf(input(VECTORS.pureRename!.diff))).toBeUndefined());
  test("binary with no sha", () => expect(patchIdentityOf(input(VECTORS.binary!.diff))).toBeUndefined());
  test("unparseable", () => expect(patchIdentityOf(input("nope\n", 0))).toBeUndefined());
  test("result holds no diff text", () => {
    const id = patchIdentityOf(input(MODIFY))!;
    expect(id.length).toBe(PATCH_PREFIX.length + 64);
    expect(id).not.toContain("THREE");
  });
});

describe("syncHashOf", () => {
  const files = [
    { path: "b", sha: "2" },
    { path: "a", sha: null },
  ];
  test("order and duplicates do not matter", () => {
    expect(syncHashOf([...files].reverse())).toBe(syncHashOf([...files, files[0]!]));
  });
  test("a changed sha or path changes it", () => {
    const base = syncHashOf(files);
    expect(syncHashOf([{ path: "b", sha: "3" }, files[1]!])).not.toBe(base);
    expect(syncHashOf([{ path: "c", sha: "2" }, files[1]!])).not.toBe(base);
    expect(syncHashOf([files[0]!, { path: "a", sha: "" }])).toBe(base);
  });
});
