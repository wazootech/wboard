import { describe, expect, test } from "bun:test";
import type { Fetch } from "@/github/client.ts";
import { knownDirectory } from "@/github/directory.ts";
import { githubMerge } from "@/github/merge.ts";

const SHA = "a".repeat(40);
const MERGED = "b".repeat(40);

interface Call {
  method: string;
  url: string;
  body?: string;
}

/** scripted answers each request with the next response, and records the calls. */
function scripted(...answers: (Response | Error)[]) {
  const calls: Call[] = [];
  const fetch: Fetch = async (url, init) => {
    calls.push({ method: init?.method ?? "GET", url: String(url), body: init?.body as string | undefined });
    const next = answers.shift();
    if (!next || next instanceof Error) throw next ?? new Error("no answer");
    return next;
  };
  return { calls, fetch };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

async function merge(fetch: Fetch, token: string | undefined = "t", org = "acme") {
  const directory = knownDirectory();
  const repo = (await directory.resolve("acme/app"))!;
  const write = githubMerge({ org, directory, fetch, ...(token && { token }) });
  return write({ change: { repo, id: "9" }, expect: { repo, id: SHA } });
}

describe("GitHub merge", () => {
  test("sends the reviewed head and a squash, and returns the merge commit", async () => {
    const s = scripted(json({ merged: true, sha: MERGED }));
    const result = await merge(s.fetch);
    expect(result).toMatchObject({ ok: true, value: { id: MERGED } });
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]?.method).toBe("PUT");
    expect(s.calls[0]?.url).toBe("https://api.github.com/repos/acme/app/pulls/9/merge");
    expect(JSON.parse(s.calls[0]?.body ?? "")).toEqual({ sha: SHA, merge_method: "squash" });
  });

  test("GitHub's refusal is refused, and is not read again", async () => {
    const s = scripted(json({}, 409));
    expect(await merge(s.fetch)).toEqual({
      ok: false,
      refusal: "refused",
      detail: "GitHub refused the merge: HTTP 409",
    });
    expect(s.calls).toHaveLength(1);
  });

  test("a lost answer is read again, and counts only if the pull request merged at that head", async () => {
    const lost = scripted(new Error("timeout"), json({ merged: true, head: { sha: SHA }, merge_commit_sha: MERGED }));
    expect(await merge(lost.fetch)).toMatchObject({ ok: true, value: { id: MERGED } });
    const moved = scripted(json({}, 502), json({ merged: true, head: { sha: "c" }, merge_commit_sha: MERGED }));
    expect(await merge(moved.fetch)).toEqual({
      ok: false,
      refusal: "unavailable",
      detail: "GitHub did not confirm the merge",
    });
  });

  test("no secret, or another org's repository, is not_granted and sends nothing", async () => {
    const s = scripted();
    expect(await merge(s.fetch, "")).toMatchObject({ ok: false, refusal: "not_granted" });
    expect(await merge(s.fetch, "t", "other")).toMatchObject({ ok: false, refusal: "not_granted" });
    expect(s.calls).toEqual([]);
  });

  test("no result carries the token", async () => {
    const s = scripted(json({}, 403));
    expect(JSON.stringify(await merge(s.fetch, "secret-token"))).not.toContain("secret-token");
  });
});
