import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { dashboard } from "@/hosted/dashboard.ts";
import { handleBackfill, type Report } from "@/hosted/backfill.ts";
import { routeToOrg } from "@/worker/route.ts";
import { BOARD, waiverWorld } from "./fixtures/waiver-world.ts";

afterEach(() => void mock.restore());

type World = Awaited<ReturnType<typeof waiverWorld>>;
const repo = { id: 7, full_name: "acme/app", created_at: "1970-01-02T00:00:00Z" };

/** owners is a world whose person is an org owner, and `github` answers their read of acme/app. */
async function owners(github = () => Response.json(repo)) {
  const w = await waiverWorld();
  w.sql.exec("DELETE FROM delegations");
  w.gh.orgRole = "admin";
  const reads: string[] = [];
  w.deps.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname !== "/repos/acme/app") return w.githubFetch(input, init);
    reads.push(new Headers(init?.headers).get("authorization") ?? "");
    return github();
  }) as typeof fetch;
  return { ...w, reads };
}

async function ask(w: World, path = "/api/backfill", headers: Record<string, string> = {}, method = "GET") {
  const all = { cookie: await w.cookie(), ...headers };
  const response = await dashboard("acme", new Request(`${BOARD}${path}`, { method, headers: all }), path, w.deps);
  const text = await response.text();
  return { status: response.status, headers: response.headers, text };
}

const report = async (w: World) => JSON.parse((await ask(w)).text) as Report;

/** storage is everything the org's object holds. */
function storage(w: World) {
  const tables = w.sql.exec("SELECT type, name, sql FROM sqlite_master ORDER BY name").toArray();
  const rows = tables
    .filter((t) => (t as { type: string }).type === "table")
    .map((t) => [(t as { name: string }).name, w.sql.exec(`SELECT * FROM ${(t as { name: string }).name}`).toArray()]);
  return JSON.stringify([tables, rows, [...w.kv]]);
}

describe("the backfill dry run route (#250)", () => {
  test("an owner gets the list, read with their own token, and nothing is stored", async () => {
    const w = await owners();
    const before = storage(w);
    const answer = await ask(w);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const { complete, entries, digest } = JSON.parse(answer.text) as Report;
    expect(complete).toBe(true);
    expect(entries).toMatchObject([{ name: "acme/app", decision: "link", id: "7", renamed: false }]);
    expect(entries[0]!.uses.runs).toBe(1);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(w.reads).toEqual(["bearer gh-ada"]);
    expect((await ask(w, "/backfill")).status).toBe(200);
    expect(storage(w)).toBe(before);
  });

  test("the page shows the list, and a redirect carries its flag", async () => {
    const w = await owners(() => Response.json({ ...repo, full_name: "acme/<web>" }));
    const page = await ask(w, "/backfill");
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("content-type")).toStartWith("text/html");
    for (const part of ["acme/app", "acme/&lt;web&gt;", "GitHub ID 7", "was renamed or moved", "nothing is stored"])
      expect(page.text).toContain(part);
    expect(page.text).not.toContain("This list is not complete");
  });

  test("a repository the person cannot read gives only the stored name and counts", async () => {
    const w = await owners(() => Response.json({ full_name: "acme/secret" }, { status: 404 }));
    const { complete, entries } = await report(w);
    expect(complete).toBe(true);
    expect(entries[0]).toMatchObject({ refusal: "not_visible", id: null, currentName: null, createdAt: null });
    expect((await ask(w, "/backfill")).text).toContain("it answers both alike");
  });

  test("a failed read refuses the name, marks the list incomplete, and logs no name", async () => {
    const logged = [spyOn(console, "error"), spyOn(console, "warn"), spyOn(console, "log")];
    const w = await owners(() => {
      throw new Error("acme/app unreachable");
    });
    const { complete, entries } = await report(w);
    expect(complete).toBe(false);
    expect(entries[0]!.refusal).toBe("read_failed");
    expect((await ask(w, "/backfill")).text).toContain("This list is not complete");
    for (const spy of logged) expect(spy).not.toHaveBeenCalled();
  });

  test("a member, a failed owner check, another org, a signed-out and a cross-site request are refused", async () => {
    const w = await owners();
    w.gh.orgRole = "member";
    for (const path of ["/api/backfill", "/backfill"]) {
      const refused = await ask(w, path);
      expect(refused.status).toBe(403);
      expect(refused.text).not.toContain("acme/app");
    }
    w.gh.orgRole = "admin";
    const cross: Record<string, string>[] = [{ "sec-fetch-site": "cross-site" }, { origin: "https://evil.test" }];
    for (const headers of cross) expect((await ask(w, "/api/backfill", headers)).status).toBe(403);
    expect((await ask(w, "/api/backfill", { "sec-fetch-site": "same-origin" })).status).toBe(200);
    expect((await ask(w, "/api/backfill", {}, "POST")).status).toBe(405);
    expect((await ask(w, "/api/backfill", { cookie: "" })).status).toBe(401);
    const verifier = w.deps.verifier;
    w.deps.verifier = () => async () => undefined as unknown as string;
    expect((await ask(w)).status).toBe(403);
    w.deps.verifier = verifier;
    w.deps.fetch = (async () => new Response("down", { status: 500 })) as unknown as typeof fetch;
    expect((await ask(w)).status).toBe(403);
    expect(w.reads).toHaveLength(1);
  });

  test("no public path reaches the report or the names behind it", async () => {
    const w = await owners();
    let forwarded = 0;
    const request = new Request(`${BOARD}/acme/internal/repositories`);
    const routed = await routeToOrg(request, new Set(["acme"]), async () => (forwarded++, new Response()));
    expect([routed.status, forwarded]).toEqual([404, 0]);
    // A caller with a bearer token is forwarded to the object, which serves the report on no path of its own.
    for (const path of ["/api/backfill", "/v1/backfill", "/backfill"]) {
      const headers = { authorization: "bearer gh-ada", "x-wboard-org": "acme" };
      const answer = await w.object.fetch(new Request(`https://presence.internal${path}`, { headers }));
      expect(answer.ok).toBe(false);
    }
    expect(w.reads).toEqual([]);
  });

  test("reads are bounded in number, time and how many run at once, and what was not read is said", async () => {
    const names = ["a", "b", "c", "d", "e"].map((n) => ({
      name: `acme/${n}`,
      uses: {},
      oldest: 1,
      newest: 1,
      undated: false,
      runs: [],
      seen: [],
    }));
    const stored = { names, cut: [] as string[], unreadable: {} };
    const run = async (reads: { most: number; atOnce: number; forMs: number }, takes = 0) => {
      let [running, peak, clock, count] = [0, 0, 0, 0];
      const response = await handleBackfill(new Request(`${BOARD}/api/backfill`), "/api/backfill", {
        org: "acme",
        presence: { fetch: async () => Response.json(stored) },
        read: async () => {
          count++;
          peak = Math.max(peak, ++running);
          await Promise.resolve();
          running--;
          clock += takes;
          return { ok: false, why: "HTTP 404" };
        },
        isOwner: async () => true,
        now: () => clock,
        reads,
      });
      const { complete, entries } = (await response!.json()) as Report;
      const unread = entries.filter((e) => e.refusal === "not_read").length;
      return { complete, peak, count, unread };
    };
    expect(await run({ most: 3, atOnce: 2, forMs: 1000 })).toEqual({ complete: false, peak: 2, count: 3, unread: 2 });
    expect(await run({ most: 9, atOnce: 1, forMs: 20 }, 10)).toEqual({ complete: false, peak: 1, count: 2, unread: 3 });
    expect(await run({ most: 9, atOnce: 9, forMs: 20 })).toEqual({ complete: true, peak: 5, count: 5, unread: 0 });
    stored.cut.push("sessions: only the oldest 1 records were read");
    expect((await run({ most: 9, atOnce: 9, forMs: 20 })).complete).toBe(false);
  });

  test("the settings page links to the report for owners only", async () => {
    const w = await owners();
    expect((await ask(w, "/settings")).text).toContain('href="backfill"');
    w.gh.orgRole = "member";
    expect((await ask(w, "/settings")).text).not.toContain('href="backfill"');
  });
});
