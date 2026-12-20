import { describe, expect, test } from "bun:test";
import { TransientError } from "@/core/scm/transient.ts";
import { captureScope } from "@/core/seal/capture.ts";
import { comparison, fakeSource, file } from "./fixtures/seal-source.ts";
import { MODIFY, VECTORS } from "./fixtures/verdict-diffs.ts";

const input = { repository: "o/r", branch: "wboard-1" };
const HEAD = "h".repeat(40);
const normal = () => fakeSource({ cmp: comparison(MODIFY, [file("src/a.ts")]) });
const diffOf = (name: string): string => VECTORS[name]?.diff ?? "";

describe("captureScope", () => {
  test("a normal push is ready with a diff base, paths and an identity", async () => {
    const source = normal();
    const scope = await captureScope(source, input);
    expect(scope).toMatchObject({ status: "ready", failure: null, endRef: HEAD, diffBase: "m".repeat(40) });
    expect(scope.patchIdentity).toStartWith("wbdiff-v1:sha256:");
    expect(scope.authoredPaths).toEqual(["src/a.ts"]);
    expect(source.calls).toEqual([`compare main...${HEAD}`]);
  });

  test("no branch, repository reads: nothing pushed", async () => {
    const scope = await captureScope(fakeSource({ branchHead: async () => null }), input);
    expect(scope).toMatchObject({
      status: "ready",
      endRef: null,
      patchIdentity: null,
      diffBase: null,
      authoredPaths: [],
    });
  });

  test("no branch, repository does not read: missing", async () => {
    const source = fakeSource({ branchHead: async () => null, repo: async () => null });
    expect(await captureScope(source, input)).toMatchObject({ status: "missing", failure: "github_unavailable" });
  });

  test("a deleted branch with a known pull reads the pull head", async () => {
    const pullHead = async () => ({ headRef: "wboard-1", headSha: "p".repeat(40), baseSha: "a".repeat(40) });
    const source = fakeSource({ pullHead, branchHead: async () => null, cmp: comparison(MODIFY, [file("src/a.ts")]) });
    expect(await captureScope(source, { ...input, pull: 7 })).toMatchObject({
      status: "ready",
      endRef: "p".repeat(40),
    });
  });

  test("a pull head on another ref is head_mismatch", async () => {
    const pullHead = async () => ({ headRef: "other", headSha: "p".repeat(40), baseSha: "a".repeat(40) });
    const scope = await captureScope(fakeSource({ pullHead }), { ...input, pull: 7 });
    expect(scope).toMatchObject({ status: "error", failure: "head_mismatch" });
  });

  test("a short file list, or a refused diff, is diff_incomplete", async () => {
    const short = { ...comparison(MODIFY, [file("src/a.ts")]), expected: 2 };
    expect(await captureScope(fakeSource({ cmp: short }), input)).toMatchObject({
      status: "error",
      failure: "diff_incomplete",
    });
    const refused = { ...comparison(MODIFY, [file("src/a.ts")]), diff: undefined };
    const scope = await captureScope(fakeSource({ cmp: refused }), input);
    expect(scope).toMatchObject({ status: "error", failure: "diff_incomplete", patchIdentity: null });
  });

  test("a complete-looking diff with fewer listed files than expected is diff_incomplete (#417)", async () => {
    const two = MODIFY + MODIFY.replaceAll("src/a.ts", "src/b.ts");
    const cmp = { ...comparison(two, [file("src/a.ts")]), expected: 2 };
    expect(await captureScope(fakeSource({ cmp }), input)).toMatchObject({
      status: "error",
      failure: "diff_incomplete",
    });
  });

  test("a full 300-file list may have been cut, so it is diff_incomplete (#417)", async () => {
    const names = Array.from({ length: 300 }, (_, i) => `src/f${i}.ts`);
    const diff = names.map((n) => MODIFY.replaceAll("src/a.ts", n)).join("");
    const cmp = comparison(
      diff,
      names.map((n) => file(n)),
    );
    expect(cmp.expected).toBe(300);
    expect(await captureScope(fakeSource({ cmp }), input)).toMatchObject({
      status: "error",
      failure: "diff_incomplete",
    });
  });

  test("a binary file with no sha is binary_unhashable", async () => {
    const cmp = comparison(diffOf("binary"), [file("i.png", { sha: null })]);
    expect(await captureScope(fakeSource({ cmp }), input)).toMatchObject({
      status: "error",
      failure: "binary_unhashable",
    });
  });

  test("a known pull that gives no head is diff_incomplete, even when the branch reads", async () => {
    const source = fakeSource({ pullHead: async () => null, cmp: comparison(MODIFY, [file("src/a.ts")]) });
    expect(await captureScope(source, { ...input, pull: 7 })).toMatchObject({
      status: "error",
      failure: "diff_incomplete",
    });
  });

  test("a pull merged with a merge commit is compared from its base commit", async () => {
    const head = "p".repeat(40);
    const pullHead = async () => ({ headRef: "wboard-1", headSha: head, baseSha: "a".repeat(40) });
    const empty = comparison("", [], head);
    const real = comparison(MODIFY, [file("src/a.ts")], "a".repeat(40));
    const compared: string[] = [];
    const source = fakeSource({
      pullHead,
      compare: async () => (compared.length === 1 ? empty : real),
    });
    const inner = source.compare;
    source.compare = (b, h) => (compared.push(b), inner(b, h));
    const scope = await captureScope(source, { ...input, pull: 7 });
    expect(scope).toMatchObject({ status: "ready", authoredPaths: ["src/a.ts"] });
    expect(compared).toEqual(["main", "a".repeat(40)]);
    const stuck = fakeSource({ pullHead, cmp: empty });
    expect(await captureScope(stuck, { ...input, pull: 7 })).toMatchObject({ failure: "diff_incomplete" });
  });

  test("a full 300-file list is diff_incomplete", async () => {
    const files = Array.from({ length: 300 }, (_, i) => file(`f${i}.ts`));
    const cmp = { ...comparison(MODIFY, files), expected: 300 };
    expect(await captureScope(fakeSource({ cmp }), input)).toMatchObject({ failure: "diff_incomplete" });
  });

  test("head modes are read only for renames whose block gives none", async () => {
    const asked: string[][] = [];
    const headModes = async (_h: string, paths: string[]) => (asked.push(paths), { "y.ts": "100644" });
    const edited = comparison(diffOf("renameWithEdits"), [file("y.ts", { previous_filename: "x.ts" })]);
    expect((await captureScope(fakeSource({ cmp: edited, headModes }), input)).status).toBe("ready");
    expect(asked).toEqual([]);
  });

  test("a transient failure is missing; any other is error", async () => {
    const transient = fakeSource({ compare: () => Promise.reject(new TransientError("rate limited")) });
    expect(await captureScope(transient, input)).toMatchObject({ status: "missing", failure: "github_unavailable" });
    const other = fakeSource({ compare: () => Promise.reject(new Error("bad json")) });
    expect(await captureScope(other, input)).toMatchObject({ status: "error", failure: "diff_incomplete" });
  });

  test("a merge of the default branch lists only the branch's own paths", async () => {
    // GitHub's three-dot compare runs from the merge base, so main's own change to main.ts is never listed.
    const source = fakeSource({ cmp: comparison(MODIFY, [file("src/a.ts")], "f".repeat(40)) });
    const scope = await captureScope(source, input);
    expect(scope.authoredPaths).toEqual(["src/a.ts"]);
    expect(scope.diffBase).toBe("f".repeat(40));
    expect(source.calls[0]).toStartWith("compare main...");
  });

  test("the identity survives a patch-preserving rebase", async () => {
    const a = await captureScope(fakeSource({ cmp: comparison(MODIFY, [file("src/a.ts")], "1".repeat(40)) }), input);
    const rebased = fakeSource({
      branchHead: async () => "2".repeat(40),
      cmp: comparison(MODIFY, [file("src/a.ts")], "3".repeat(40)),
    });
    const b = await captureScope(rebased, input);
    expect(b.endRef).not.toBe(a.endRef);
    expect(b.patchIdentity).toBe(a.patchIdentity);
  });

  test("a pure rename lists both paths and takes its mode from the head tree", async () => {
    const cmp = comparison(diffOf("pureRename"), [file("y.ts", { previous_filename: "x.ts", status: "renamed" })]);
    const headModes = async () => ({ "y.ts": "100644" });
    const scope = await captureScope(fakeSource({ cmp, headModes }), input);
    expect(scope.authoredPaths).toEqual(["x.ts", "y.ts"]);
    expect(scope.patchIdentity).not.toBeNull();
    const again = await captureScope(fakeSource({ cmp, headModes }), input);
    expect(again.patchIdentity).toBe(scope.patchIdentity);
    const unknown = await captureScope(fakeSource({ cmp }), input);
    expect(unknown).toMatchObject({ status: "error", failure: "diff_incomplete" });
  });

  test("a mode-only change is listed and has an identity", async () => {
    const cmp = comparison(diffOf("modeOnly"), [file("run.sh")]);
    const scope = await captureScope(fakeSource({ cmp }), input);
    expect(scope).toMatchObject({ status: "ready", authoredPaths: ["run.sh"] });
    expect(scope.patchIdentity).not.toBeNull();
  });

  test("the scope carries no diff text and no file bodies", async () => {
    const text = JSON.stringify(await captureScope(normal(), input));
    for (const line of ["THREE", "four", "diff --git", "@@"]) expect(text).not.toContain(line);
  });
});
