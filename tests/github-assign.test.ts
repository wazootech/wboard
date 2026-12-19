import { describe, expect, test } from "bun:test";
import type { Fetch } from "@/core/fetch.ts";
import type { AssignRequest } from "@/core/scm/provider.ts";
import { assignIfFree } from "@/commands/claim.ts";
import { githubAssign } from "@/github/assign.ts";
import { transitionalDirectory } from "@/github/directory.ts";
import { githubReadActor } from "@/github/viewer.ts";

const TOKEN = "secret-token";

interface Call {
  url: string;
  method: string;
  body?: string;
}

/** world answers acme/app's id, issue #7 with `assignees`, and the assign POST with `postStatus`. */
function world(assignees: unknown[], opts: { getStatus?: number; postStatus?: number } = {}) {
  const calls: Call[] = [];
  const fetcher: Fetch = async (url, init) => {
    const method = init.method ?? "GET";
    calls.push({ url, method, body: typeof init.body === "string" ? init.body : undefined });
    if (url.endsWith("/repos/acme/app")) return Response.json({ id: 5 });
    if (method === "POST") return new Response("{}", { status: opts.postStatus ?? 201 });
    if (opts.getStatus) return new Response("no", { status: opts.getStatus });
    return Response.json({ assignees });
  };
  return { calls, fetcher };
}

async function assign(w: ReturnType<typeof world>, onlyIfFree = true) {
  const directory = transitionalDirectory(TOKEN, w.fetcher);
  const repo = await directory.resolve("acme/app");
  if (!repo) throw new Error("no repo");
  const request: AssignRequest = { item: { repo, kind: "issue", id: "7" }, account: "9", handle: "ada", onlyIfFree };
  return githubAssign({ token: TOKEN, directory, fetch: w.fetcher })(request);
}

describe("githubAssign", () => {
  test("assigns a free issue by login", async () => {
    const w = world([]);
    const result = await assign(w);
    expect(result).toMatchObject({ ok: true, value: { assigned: true }, as: { account: "9", handle: "ada" } });
    const post = w.calls.find((call) => call.method === "POST");
    expect(post?.url).toBe("https://api.github.com/repos/acme/app/issues/7/assignees");
    expect(post?.body).toBe(JSON.stringify({ assignees: ["ada"] }));
  });

  test("leaves a taken issue alone", async () => {
    const w = world([{ login: "bob" }]);
    expect(await assign(w)).toMatchObject({ ok: true, value: { assigned: false } });
    expect(w.calls.some((call) => call.method === "POST")).toBe(false);
  });

  test("without onlyIfFree it assigns without reading", async () => {
    const w = world([{ login: "bob" }]);
    expect(await assign(w, false)).toMatchObject({ ok: true, value: { assigned: true } });
    expect(w.calls.filter((call) => call.url.endsWith("/issues/7"))).toHaveLength(0);
  });

  test("a failed read says so, with the same words as before", async () => {
    const result = await assign(world([], { getStatus: 500 }));
    expect(result).toEqual({
      ok: false,
      refusal: "unavailable",
      detail: "could not read acme/app#7 to assign it (HTTP 500)",
    });
  });

  test("a failed assign is a refusal, and no result carries the token", async () => {
    const result = await assign(world([], { postStatus: 403 }));
    expect(result).toEqual({ ok: false, refusal: "not_granted", detail: "could not assign acme/app#7 (HTTP 403)" });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });
});

describe("assignIfFree never throws", () => {
  type Answer = Response | "timeout";
  const repoOk = (url: string) => (url.endsWith("/repos/acme/app") ? Response.json({ id: 5 }) : undefined);
  const cases: [string, (url: string, method: string) => Answer][] = [
    ["lookup timeout", () => "timeout"],
    ["lookup 403", () => new Response("no", { status: 403 })],
    ["lookup 500", () => new Response("no", { status: 500 })],
    ["issue read timeout", (u) => repoOk(u) ?? "timeout"],
    ["assign timeout", (u, m) => repoOk(u) ?? (m === "POST" ? "timeout" : Response.json({ assignees: [] }))],
  ];
  for (const [name, answer] of cases) {
    test(name, async () => {
      const original = globalThis.fetch;
      globalThis.fetch = (async (url: string, init?: RequestInit) => {
        const result = answer(String(url), init?.method ?? "GET");
        if (result === "timeout") throw new DOMException("timeout", "TimeoutError");
        return result;
      }) as unknown as typeof fetch;
      try {
        const warning = await assignIfFree(TOKEN, "acme/app#7", "ada");
        expect(warning).toContain("acme/app#7");
        expect(warning).not.toContain(TOKEN);
      } finally {
        globalThis.fetch = original;
      }
    });
  }
});

describe("githubReadActor", () => {
  const graphql =
    (data: unknown): Fetch =>
    async () =>
      Response.json({ data });

  test("reads the viewer's ID and login", async () => {
    const fact = await githubReadActor(TOKEN, graphql({ viewer: { login: "Ada", databaseId: 9 } }))();
    expect(fact).toEqual({ state: "present", value: { account: "9", handle: "Ada" } });
  });

  test("a reply without a viewer is absent", async () => {
    expect((await githubReadActor(TOKEN, graphql({}))()).state).toBe("absent");
  });
});
