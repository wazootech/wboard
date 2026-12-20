import { describe, expect, test } from "bun:test";
import type { GitHubAccess } from "@/backend/contract.ts";
import { githubAccess } from "@/github/access.ts";
import { knownDirectory } from "@/github/directory.ts";
import { githubMerge } from "@/github/merge.ts";
import type { Fetch } from "@/github/client.ts";

const TOKEN = "secret-token";
const SHA = "a".repeat(40);

const answers =
  (...rs: (Response | Error)[]): Fetch =>
  async () => {
    const next = rs.shift();
    if (!next || next instanceof Error) throw next ?? new Error("no answer");
    return next;
  };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

async function access(mint: ((repo: string) => Promise<GitHubAccess>) | undefined) {
  const directory = knownDirectory();
  const repo = (await directory.resolve("acme/app"))!;
  return { run: githubAccess({ org: "acme", directory, ...(mint && { mint }) }), repo };
}

describe("GitHub credentials never carry the merge token", () => {
  test("merge success, unavailable and not_granted results omit it", async () => {
    const directory = knownDirectory();
    const repo = (await directory.resolve("acme/app"))!;
    const req = { change: { repo, id: "9" }, expect: { repo, id: SHA } };
    const run = (fetch: Fetch, token: string) => githubMerge({ org: "acme", directory, fetch, token })(req);
    const ok = await run(answers(json({ merged: true, sha: "b".repeat(40) })), TOKEN);
    const unavailable = await run(answers(json({}, 502), json({ merged: false })), TOKEN);
    const denied = await githubMerge({ org: "acme", directory, fetch: answers() })(req);
    expect(ok.ok).toBe(true);
    expect(unavailable).toMatchObject({ ok: false, refusal: "unavailable" });
    expect(denied).toMatchObject({ ok: false, refusal: "not_granted" });
    for (const r of [ok, unavailable, denied]) expect(JSON.stringify(r)).not.toContain(TOKEN);
  });

  test("access refusals and a rethrown transient error omit it", async () => {
    const minted = await access(async () => ({ token: "fix-token" }));
    const refused = await minted.run(minted.repo, ["merge"]);
    expect(refused).toMatchObject({ ok: false, refusal: "refused" });
    const none = await access(undefined);
    const denied = await none.run(none.repo, ["comment"]);
    expect(denied).toMatchObject({ ok: false, refusal: "not_granted" });
    const failing = await access(async () => {
      throw new Error("the App is not installed");
    });
    const unavailable = await failing.run(failing.repo, ["push_branch"]);
    expect(unavailable).toMatchObject({ ok: false, refusal: "unavailable" });
    const transient = await access(async () => {
      throw new TypeError("network");
    });
    const thrown = await transient.run(transient.repo, ["push_branch"]).catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(TypeError);
    for (const r of [refused, denied, unavailable, String(thrown)]) expect(JSON.stringify(r)).not.toContain(TOKEN);
  });

  test("each grant returns its own capability list", async () => {
    const a = await access(async () => ({ token: "t" }));
    const first = await a.run(a.repo, ["comment"]);
    if (!first.ok) throw new Error("expected a grant");
    first.value.capabilities.pop();
    const second = await a.run(a.repo, ["comment"]);
    expect(second.ok && second.value.capabilities).toHaveLength(4);
  });
});
