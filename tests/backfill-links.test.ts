import { afterEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { appliesAt, type RepositoryLink } from "@/core/scm/link.ts";
import type { Report } from "@/hosted/backfill.ts";
import { durableLogSql, EventLog } from "@/worker/event-log.ts";
import { approveLinks, LinkConflict, storedLinks } from "@/worker/link-store.ts";
import { saveRun } from "@/worker/run-tables.ts";
import { ask, later, owners, repo, storage, type World } from "./fixtures/backfill-world.ts";
import { session } from "./fixtures/run-world.ts";
import { BOARD, CSRF } from "./fixtures/waiver-world.ts";

afterEach(() => {
  mock.restore();
  setSystemTime();
});

const HEADERS = { origin: BOARD, "content-type": "application/json", "x-wboard-token": CSRF };
const APPROVE = "/api/backfill/approve";
const WITHDRAW = "/api/backfill/withdraw";

async function post(w: World, path: string, body: unknown, headers: Record<string, string> = HEADERS) {
  const answer = await ask(w, path, headers, "POST", true, body);
  return {
    status: answer.status,
    ...(JSON.parse(answer.text) as { message?: string; error?: string; links?: string }),
  };
}

/** seen is what a person's page holds after they opened the report. */
async function seen(w: World, names = ["acme/app"]) {
  const { cutoff, digest } = JSON.parse((await ask(w)).text) as Report;
  later();
  return { cutoff, digest, names };
}

const log = (w: World) =>
  new EventLog(durableLogSql({ sql: w.sql, transactionSync: w.sql.transactionSync }), () => "acme");
const links = (w: World) => storedLinks(log(w));
const events = (w: World) =>
  w.sql.exec("SELECT envelope FROM events WHERE kind = 'decision_recorded'").toArray() as { envelope: string }[];

describe("approving repository links (#250)", () => {
  test("an owner stores exactly what they approved, with its period, and nothing older changes", async () => {
    const w = await owners();
    const body = await seen(w);
    const before = storage(w);
    const answer = await post(w, APPROVE, body);
    expect([answer.status, answer.message]).toEqual([200, "Stored. New links: 1."]);
    const [link] = links(w);
    expect(link).toMatchObject({
      name: "acme/app",
      from: 864_000_000,
      to: body.cutoff.at,
      rows: body.cutoff.rows,
      flags: ["unconfirmed"],
      approvedBy: 42,
      approvedLogin: "ada",
      digest: body.digest,
      withdrawnAt: null,
    });
    expect(link!.repo).toMatch(/^repo_/);
    expect(answer.links).toContain("Approved by ada (account 42)");

    const after = storage(w);
    for (const line of before.schema) expect(after.schema).toContain(line);
    const changed = Object.keys(before.rows).filter((t) => before.rows[t]!.join() !== after.rows[t]!.join());
    // Only the log gains a row: its old rows are the same, and every other table it had is untouched.
    expect(changed).toEqual(["events"]);
    expect(after.rows.events!.slice(0, -1)).toEqual(before.rows.events!);
    expect(after.kv).toBe(before.kv);
    const [logged] = events(w);
    expect(JSON.parse(logged!.envelope).detail).toEqual({
      decision: "repository_links_approved",
      digest: body.digest,
      links: 1,
    });
    expect(logged!.envelope).not.toContain("acme/app");
  });

  test("approving the same again changes nothing, so a lost answer or a double click is safe", async () => {
    const w = await owners();
    const body = await seen(w);
    const both = await Promise.all([post(w, APPROVE, body), post(w, APPROVE, body)]);
    // The second one either finds the list being built and says so, or comes after and stores nothing new.
    for (const answer of both)
      expect(answer.message ?? answer.error).toMatch(/New links: 1|already stored|Another report is being built/);
    expect(links(w)).toHaveLength(1);
    const before = storage(w);
    later();
    const again = await post(w, APPROVE, body);
    expect([again.status, again.message]).toEqual([200, "These links were already stored. Nothing changed."]);
    expect(storage(w)).toEqual(before);
    expect(links(w)).toHaveLength(1);
  });

  test("an approval waits for no minute, but not while a report is being built", async () => {
    const w = await owners();
    const body = await seen(w);
    const internal = () => {
      const url = `https://presence.internal/internal/repositories?cutoff=${encodeURIComponent(JSON.stringify(body.cutoff))}`;
      return w.object.fetch(new Request(url, { headers: { "x-wboard-org": "acme" } }));
    };
    const both = await Promise.all([internal(), internal()]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 429]);
    expect((await internal()).status).toBe(200);
  });

  test("a record made after the cutoff changes nothing", async () => {
    const w = await owners();
    const body = await seen(w);
    const late = session({ id: "ws_late", task: "acme/later#1", intentKey: "later", startedAt: body.cutoff.at + 1 });
    // A run needs a delegation to exist as it is inserted.
    w.sql.exec(
      "INSERT INTO delegations (id, work_item, status, delegator, expires_at, detail) VALUES ('dlg_seeded', 'a/b#1', 'granted', 'x', 0, '{}')",
    );
    saveRun(w.sql, late, true);
    w.sql.exec("DELETE FROM delegations");
    expect((await post(w, APPROVE, body)).status).toBe(200);
    expect(links(w).map((l) => l.name)).toEqual(["acme/app"]);
  });

  const refusals: [string, string, (w: World, body: Awaited<ReturnType<typeof seen>>) => unknown, number][] = [
    ["another digest", "The list changed", (_, b) => ({ ...b, digest: "0".repeat(64) }), 409],
    [
      "a repository that changed on GitHub",
      "The list changed",
      (w, b) => ((w.answer.repo = () => Response.json({ ...repo, id: 8 })), b),
      409,
    ],
    [
      "an incomplete list",
      "not complete",
      (w, b) => ((w.answer.repo = () => new Response("", { status: 500 })), b),
      409,
    ],
    ["a name not in the list", "acme/other is not a proposed link", (_, b) => ({ ...b, names: ["acme/other"] }), 409],
    ["one bad name among good ones", "not a proposed link", (_, b) => ({ ...b, names: ["acme/app", "x/y"] }), 409],
    ["no names", "send the cutoff", (_, b) => ({ ...b, names: [] }), 400],
    ["no cutoff", "send the cutoff", (_, b) => ({ ...b, cutoff: undefined }), 400],
    ["a cutoff not yet passed", "send the cutoff", (_, b) => ({ ...b, cutoff: { at: 9e15, rows: {} } }), 400],
    [
      "a cutoff with a bad position",
      "send the cutoff",
      (_, b) => ({ ...b, cutoff: { ...b.cutoff, rows: { events: "1" } } }),
      400,
    ],
  ];
  test.each(refusals)("%s is refused, says what to do, and stores nothing", async (_, why, change, status) => {
    const w = await owners();
    const body = change(w, await seen(w));
    const before = storage(w);
    const answer = await post(w, APPROVE, body);
    expect(answer.status).toBe(status);
    expect(answer.error).toContain(why);
    if (status === 409) expect(answer.error).toContain("Nothing was stored.");
    expect(storage(w)).toEqual(before);
  });

  test("only an owner on their own page can write, and no other path reaches the writes", async () => {
    const w = await owners();
    const body = await seen(w);
    const before = storage(w);
    for (const path of [APPROVE, WITHDRAW]) {
      for (const bad of [{ origin: "https://evil.test" }, { "x-wboard-token": "guess" }, { "content-type": "text/x" }])
        expect((await post(w, path, body, { ...HEADERS, ...bad })).status).toBe(403);
      w.gh.orgRole = "member";
      expect((await post(w, path, body)).error).toBe("only org owners can change links");
      w.gh.orgRole = "admin";
      expect((await post(w, path, body, { ...HEADERS, cookie: "" })).status).toBe(401);
      expect((await ask(w, path, HEADERS, "GET", true)).status).toBe(405);
      const headers = { authorization: "bearer gh-ada", "x-wboard-org": "acme", ...HEADERS };
      const direct = new Request(`https://presence.internal${path}`, { method: "POST", headers, body: "{}" });
      expect((await w.object.fetch(direct)).ok).toBe(false);
    }
    const nameless = await ask(w, APPROVE, { ...HEADERS, cookie: await w.cookie(null) }, "POST", true, body);
    expect(nameless.text).toContain("no account ID");
    expect(storage(w)).toEqual(before);
  });

  test("a failed write says it may not have happened, and logs no name", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    const w = await owners();
    const body = await seen(w);
    const fetch = w.object.fetch.bind(w.object);
    w.object.fetch = async () => {
      throw new Error("acme/app");
    };
    const answer = await post(w, APPROVE, body);
    w.object.fetch = fetch;
    expect(answer).toMatchObject({ status: 503, error: expect.stringContaining("Press again") });
    expect(logged.mock.calls).toEqual([["wboard backfill: a change failed"]]);
  });

  test("another repository for an overlapping period is refused, and the whole list with it", async () => {
    const w = await owners();
    await post(w, APPROVE, await seen(w));
    const [first] = links(w);
    const base = { providerCreatedAt: 0, from: first!.to, flags: [] };
    const approval = {
      cutoff: { at: first!.to + 10, rows: {} },
      digest: "d",
      by: { userId: 9, login: "bob" },
      links: [
        { ...base, name: "acme/new", providerId: "11" },
        { ...base, name: "acme/app", providerId: "8" },
      ],
    };
    const before = storage(w);
    const profile = "prof_00000000-0000-4000-8000-000000000009";
    expect(() => approveLinks(log(w), approval, profile)).toThrow(LinkConflict);
    expect(storage(w)).toEqual(before);
    // The same repository for a longer period adds a row and rewrites none.
    const longer = { ...approval, links: [{ ...base, name: "acme/app", providerId: "7", from: first!.from }] };
    expect(approveLinks(log(w), longer, profile)).toBe(1);
    expect(links(w).map((l) => [l.id, l.repo, l.to])).toEqual([
      [2, first!.repo, first!.to + 10],
      [1, first!.repo, first!.to],
    ]);
    // Another repository for a later period is no conflict.
    const after = { at: first!.to + 100, rows: {} };
    const later8 = {
      ...approval,
      cutoff: after,
      links: [{ ...base, name: "acme/app", providerId: "8", from: after.at }],
    };
    expect(approveLinks(log(w), later8, profile)).toBe(1);
  });

  test("the page's refusal for a conflict says what to do", async () => {
    const w = await owners();
    await post(w, APPROVE, await seen(w));
    w.answer.repo = () => Response.json({ ...repo, id: 8 });
    const conflict = await post(w, APPROVE, await seen(w));
    expect(conflict.status).toBe(409);
    expect(conflict.error).toContain("already linked to another repository");
    expect(conflict.error).toContain("Withdraw that link first");
    expect(links(w)).toHaveLength(1);
  });

  test("a withdrawn link stays, never applies, and can be approved again", async () => {
    const w = await owners();
    const body = await seen(w);
    await post(w, APPROVE, body);
    const [link] = links(w) as [RepositoryLink];
    expect([link.from - 1, link.from, link.to, link.to + 1].map((at) => appliesAt(link, at))).toEqual([
      false,
      true,
      true,
      false,
    ]);
    const answer = await post(w, WITHDRAW, { id: link.id });
    expect([answer.status, answer.message]).toEqual([200, "Withdrawn. It no longer applies."]);
    expect(answer.links).toContain("Withdrawn by ada (account 42)");
    const [gone] = links(w) as [RepositoryLink];
    expect(gone).toMatchObject({ id: link.id, withdrawnBy: 42, repo: link.repo });
    expect(appliesAt(gone, gone.from)).toBe(false);
    expect(JSON.parse(events(w).at(-1)!.envelope).detail).toEqual({
      decision: "repository_link_withdrawn",
      repository_id: link.repo,
    });
    const before = storage(w);
    expect((await post(w, WITHDRAW, { id: link.id })).status).toBe(200);
    expect((await post(w, WITHDRAW, { id: 99 })).status).toBe(404);
    expect((await post(w, WITHDRAW, { id: "1" })).status).toBe(400);
    expect(storage(w)).toEqual(before);
    expect(() => w.sql.exec("DELETE FROM repository_links")).toThrow("append-only");
    expect(() => w.sql.exec("UPDATE repository_links SET repo_id = 'x'")).toThrow("append-only");
    later();
    await post(w, APPROVE, body);
    expect(links(w).map((l) => l.withdrawnAt === null)).toEqual([true, false]);
  });

  test("the page ticks clean links, leaves flagged ones off, and shows what is stored, even too soon", async () => {
    const w = await owners();
    const page = (await ask(w, "/backfill")).text;
    expect(page).toContain('<input type="checkbox" name="link" value="acme/app" checked />');
    expect(page).toContain('id="review">Approve<');
    w.answer.repo = () => Response.json({ ...repo, full_name: "acme/web" });
    expect((await ask(w, "/backfill")).text).toContain('value="acme/app" data-flagged="1" />');
    w.answer.repo = () => new Response("", { status: 404 });
    const refused = (await ask(w, "/backfill")).text;
    expect(refused).not.toContain('type="checkbox"');
    expect(refused).not.toContain('id="review"');
    w.answer.repo = () => new Response("", { status: 500 });
    expect((await ask(w, "/backfill")).text).not.toContain('id="review"');
    w.answer.repo = () => Response.json(repo);
    await post(w, APPROVE, await seen(w));
    await ask(w, "/backfill");
    const soon = await ask(w, "/backfill", {}, "GET", true);
    expect(soon.status).toBe(429);
    expect(soon.text).toContain('data-withdraw="1"');
    expect(soon.text).toContain(`data-token="${CSRF}"`);
  });
});
