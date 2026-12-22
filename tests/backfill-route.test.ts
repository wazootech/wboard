import { afterEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { dashboard } from "@/hosted/dashboard.ts";
import { handleBackfill, type Report } from "@/hosted/backfill.ts";
import { backfillPage } from "@/hosted/backfill-page.ts";
import { routeToOrg } from "@/worker/route.ts";
import { BOARD, waiverWorld } from "./fixtures/waiver-world.ts";

afterEach(() => {
  mock.restore();
  setSystemTime();
});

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

let clock = Date.now();

/** ask sends a request a minute and more after the last one, unless `soon`. */
async function ask(
  w: World,
  path = "/api/backfill",
  headers: Record<string, string> = {},
  method = "GET",
  soon = false,
) {
  if (!soon) setSystemTime(new Date((clock += 61_000)));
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
    expect(entries).toMatchObject([{ name: "acme/app", decision: "link", id: "7", flags: ["unconfirmed"] }]);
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
    const parts = [
      "acme/app",
      "acme/&lt;web&gt;",
      "GitHub ID 7",
      "was renamed or moved",
      "No recorded repository ID for these runs",
    ];
    for (const part of [...parts, "nothing is stored", "The digest fixes what you approve", "message bodies"])
      expect(page.text).toContain(part);
    expect(page.text).not.toContain("This list is not complete");
    // The JSON is in the page, so saving it needs no second request.
    const data = /href="data:application\/json;charset=utf-8,([^"]*)"/.exec(page.text)![1]!;
    expect((JSON.parse(decodeURIComponent(data)) as Report).entries[0]!.name).toBe("acme/app");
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

  test("one report runs at a time, and at most one a minute, with a plain message", async () => {
    const w = await owners();
    const internal = () =>
      w.object.fetch(
        new Request("https://presence.internal/internal/repositories", { headers: { "x-wboard-org": "acme" } }),
      );
    const both = await Promise.all([internal(), internal()]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 429]);
    const soon = await ask(w, "/backfill", {}, "GET", true);
    expect(soon.status).toBe(429);
    expect(soon.text).toContain("less than a minute ago");
    expect(soon.headers.get("content-type")).toStartWith("text/html");
    expect(soon.text).toContain("Back to settings");
    expect((await ask(w, "/api/backfill", {}, "GET", true)).status).toBe(429);
    expect(soon.headers.get("cache-control")).toBe("no-store");
    expect((await ask(w)).status).toBe(200);
  });

  test("a record with a name that cannot be read marks the list incomplete and is shown", async () => {
    const w = await owners();
    w.sql.exec("UPDATE sessions SET task = 'not a name'");
    const { complete, unreadable } = await report(w);
    expect([complete, unreadable]).toEqual([false, { runs: 1 }]);
    const page = (await ask(w, "/backfill")).text;
    expect(page).toContain("cannot be approved");
    expect(page).toContain("runs: 1 records hold a name wboard cannot read");
  });

  test("the page escapes what it shows, lists risky links first, then clean ones, then refused", () => {
    const entry = { uses: { runs: 5 }, oldest: 1, newest: 2, id: "7", createdAt: 0, detail: null, refusal: null };
    const link = { ...entry, decision: "link" as const, currentName: "a/b", runs: 1, flags: [], confirmedSince: 1 };
    const page = backfillPage("<org>", {
      version: 1,
      complete: false,
      cutoff: { at: 1, rows: {} },
      cut: ["<cut>"],
      unreadable: {},
      digest: "d",
      entries: [
        { ...link, name: "a/refused", decision: "refused", refusal: "legal", currentName: null, runs: 0 },
        { ...link, name: "a/unconfirmed", flags: ["unconfirmed"], confirmedSince: null },
        { ...link, name: "a/late", flags: ["confirmed_since"], confirmedSince: 86_400_000 },
        { ...link, name: "a/clean" },
        { ...link, name: "a/<risky>", flags: ["shared"] },
      ],
    });
    expect(page).not.toMatch(/<org>|<cut>|<risky>/);
    expect(page).toContain("&lt;cut&gt;");
    // The notes are muted and do not move a link up; only a warning does.
    expect(page).toContain('<p class="muted">No recorded repository ID for these runs.</p>');
    expect(page).toContain(
      '<p class="muted">Not confirmed: approve only if this name always meant this repository.</p>',
    );
    expect(page.match(/Nothing to do: it stays unlinked\.<\/p><\/article>/g)).toHaveLength(1);
    expect(page).toContain("2 of 4 links have no evidence for their older records");
    expect(page).toContain("5 run records.");
    const at = ["&lt;risky&gt;", "unconfirmed", "late", "clean", "refused"].map((n) => page.indexOf(`<h2>a/${n}</h2>`));
    expect(at).toEqual(at.toSorted((a, b) => a - b));
    expect(at[0]).toBeGreaterThan(0);
  });

  test("a report that fails says so, and logs one fixed line", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    const answer = await handleBackfill(new Request(`${BOARD}/api/backfill`), "/api/backfill", {
      org: "acme",
      presence: {
        fetch: async () => {
          throw new Error("acme/secret");
        },
      },
      read: async () => ({ ok: false, why: "HTTP 404" }),
      isOwner: async () => true,
      now: Date.now,
    });
    expect(answer!.status).toBe(503);
    expect(await answer!.text()).not.toContain("secret");
    expect(logged.mock.calls).toEqual([["wboard backfill: the report failed"]]);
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
    const stored = { cutoff: { at: 1, rows: {} }, names, known: {}, cut: [] as string[], unreadable: {} };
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
    stored.cut.push("sessions: only 1 records were read");
    expect((await run({ most: 9, atOnce: 9, forMs: 20 })).complete).toBe(false);
  });

  test("a refused or limited read leaves the list incomplete; a final answer does not", async () => {
    for (const [status, complete, headers] of [
      [401, false, {}],
      [403, true, {}],
      [403, false, { "x-ratelimit-remaining": "0" }],
      [403, false, { "retry-after": "60" }],
      [429, false, {}],
      [451, true, {}],
    ] as const) {
      const w = await owners(() => new Response("{}", { status, headers }));
      expect([status, (await report(w)).complete]).toEqual([status, complete]);
    }
  });

  test("a secondary rate limit says so only in its message, and leaves the list incomplete", async () => {
    const logged = [spyOn(console, "error"), spyOn(console, "warn"), spyOn(console, "log")];
    const headers = { "x-ratelimit-remaining": "4000" };
    const body = { message: "You have exceeded a secondary RATE limit. acme/secret" };
    const limited = await owners(() => Response.json(body, { status: 403, headers }));
    const answer = await ask(limited);
    expect(JSON.parse(answer.text)).toMatchObject({ complete: false, entries: [{ refusal: "rate_limited" }] });
    expect(answer.text).not.toContain("secondary");
    const plain = () => Response.json({ message: "Resource not accessible" }, { status: 403 });
    for (const read of [plain, () => new Response("rate limit, not JSON", { status: 403 })]) {
      const w = await owners(read);
      expect(await report(w)).toMatchObject({ complete: true, entries: [{ refusal: "forbidden" }] });
    }
    for (const spy of logged) expect(spy).not.toHaveBeenCalled();
  });

  test("the settings page links to the report for owners only", async () => {
    const w = await owners();
    expect((await ask(w, "/settings")).text).toContain('href="backfill"');
    w.gh.orgRole = "member";
    expect((await ask(w, "/settings")).text).not.toContain('href="backfill"');
  });
});
