import { describe, expect, test } from "bun:test";
import { TransientError } from "@/core/scm/transient.ts";
import { githubSource } from "@/github/compare.ts";
import { MODIFY } from "./fixtures/verdict-diffs.ts";

const ref = { owner: "o", repo: "r", number: 1 };
type Answer = Response | (() => Response);

/** stub answers each URL by its tail and records the URLs and headers it saw. */
function stub(answers: Record<string, Answer>) {
  const urls: string[] = [];
  const accepts: string[] = [];
  const fetch = (async (url: string, init?: RequestInit) => {
    urls.push(url);
    accepts.push(String((init?.headers as Record<string, string> | undefined)?.accept));
    const key = Object.keys(answers).find((k) => url.endsWith(k));
    if (!key) return new Response("{}", { status: 404 });
    const a = answers[key] as Answer;
    return typeof a === "function" ? a() : a;
  }) as unknown as typeof globalThis.fetch;
  return { source: githubSource({ fetch }, ref), urls, accepts };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const A = "a".repeat(40);

describe("githubSource", () => {
  test("repo, and a branch head, read from the right paths", async () => {
    const { source, urls } = stub({
      "/r": json({ default_branch: "main" }),
      "/git/ref/heads/wboard/1": json({ object: { sha: A } }),
    });
    expect(await source.repo()).toEqual({ defaultBranch: "main" });
    expect(await source.branchHead("wboard/1")).toBe(A);
    expect(urls[1]).toBe("https://api.github.com/repos/o/r/git/ref/heads/wboard/1");
  });

  test("a 404 branch is null; a 403 is transient", async () => {
    expect(await stub({}).source.branchHead("x")).toBeNull();
    const { source } = stub({ "/git/ref/heads/x": new Response("limit", { status: 403 }) });
    await expect(source.branchHead("x")).rejects.toBeInstanceOf(TransientError);
  });

  test("a compare reads the first page and the diff over three dots", async () => {
    const meta = { merge_base_commit: { sha: A }, files: [{ filename: "src/a.ts", sha: "b", status: "modified" }] };
    const { source, urls, accepts } = stub({
      "per_page=1&page=1": json(meta),
      "main...h": new Response(MODIFY),
    });
    const cmp = await source.compare("main", "h");
    expect(cmp).toMatchObject({ mergeBase: A, expected: 1, diff: MODIFY });
    expect(urls[0]).toContain("/compare/main...h?per_page=1");
    expect(accepts[1]).toBe("application/vnd.github.diff");
  });

  test("a diff GitHub refuses with 406 or 422 is undefined", async () => {
    for (const status of [406, 422]) {
      const meta = { merge_base_commit: { sha: A }, files: [] };
      const { source } = stub({ "per_page=1&page=1": json(meta), "main...h": new Response("x", { status }) });
      expect((await source.compare("main", "h")).diff).toBeUndefined();
    }
  });

  test("a body that fails mid-stream is transient", async () => {
    const broken = () => {
      const body = new ReadableStream({
        pull(c) {
          c.error(new TypeError("terminated"));
        },
      });
      return new Response(body);
    };
    const meta = { merge_base_commit: { sha: A }, files: [] };
    const { source } = stub({ "per_page=1&page=1": json(meta), "main...h": broken });
    await expect(source.compare("main", "h")).rejects.toBeInstanceOf(TransientError);
  });

  test("a pull from a fork is refused", async () => {
    const pull = (full: string) => ({ head: { ref: "wboard-1", sha: A, repo: { full_name: full } }, base: { sha: A } });
    const own = stub({ "/pulls/1": json(pull("O/r")) });
    expect(await own.source.pullHead(1)).toEqual({ headRef: "wboard-1", headSha: A, baseSha: A });
    const fork = stub({ "/pulls/1": json(pull("someone/r")) });
    await expect(fork.source.pullHead(1)).rejects.toThrow();
    expect(await stub({ "/pulls/1": json({}) }).source.pullHead(1)).toBeNull();
  });

  test("a truncated tree gives no modes; a whole one gives the wanted ones", async () => {
    const tree = {
      truncated: false,
      tree: [
        { path: "y.ts", mode: "100644" },
        { path: "z", mode: "100755" },
      ],
    };
    const whole = stub({ "/git/trees/h?recursive=1": json(tree) });
    expect(await whole.source.headModes("h", ["y.ts"])).toEqual({ "y.ts": "100644" });
    const cut = stub({ "/git/trees/h?recursive=1": json({ ...tree, truncated: true }) });
    expect(await cut.source.headModes("h", ["y.ts"])).toEqual({});
  });
});
