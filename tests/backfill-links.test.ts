import { afterEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { GITHUB } from "@/core/scm/github.ts";
import { issueList } from "@/hosted/backfill-list.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { appliesTo, type RepositoryLink } from "@/core/scm/link.ts";
import type { Report } from "@/hosted/backfill.ts";
import { ask, later, owners, repo, storage, type World } from "./fixtures/backfill-world.ts";
import { APPROVE, events, HEADERS, links, post, seedRun, seen, WITHDRAW } from "./fixtures/backfill-links.ts";
import { session } from "./fixtures/run-world.ts";
import { CSRF } from "./fixtures/waiver-world.ts";

afterEach(() => {
  mock.restore();
  setSystemTime();
});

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
    expect(answer.links).toContain("ada (account 42) on ");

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
    seedRun(w, late);
    expect((await post(w, APPROVE, body)).status).toBe(200);
    expect(links(w).map((l) => l.name)).toEqual(["acme/app"]);
  });

  const refusals: [string, string, (w: World, body: Awaited<ReturnType<typeof seen>>) => unknown, number][] = [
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
    ["an unmarked warning", "was not acknowledged", (_, b) => ({ ...b, acknowledged: [] }), 409],
    ["no names", "send the list", (_, b) => ({ ...b, names: [] }), 400],
    ["no list", "send the list", (_, b) => ({ ...b, list: undefined }), 400],
    ["acknowledgements that are not names", "send the list", (_, b) => ({ ...b, acknowledged: true }), 400],
    ["an unknown list", "expired, or was not made for you", (_, b) => ({ ...b, list: "zzzz" }), 409],
    [
      "an altered list",
      "expired, or was not made for you",
      (_, b) => ({ ...b, list: `${b.list.slice(0, -4)}AAAA` }),
      409,
    ],
    [
      "an expired list",
      "expired, or was not made for you",
      (_, b) => (setSystemTime(new Date(Date.now() + 3_600_000)), b),
      409,
    ],
    [
      "a person who stops being an owner while GitHub is read",
      "only org owners can change links",
      (w, b) => ((w.answer.repo = () => ((w.gh.orgRole = "member"), Response.json(repo))), b),
      403,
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

  test("a list made for another person or org is refused, and one outlives a restart of the object", async () => {
    const w = await owners();
    const body = await seen(w);
    const other = await post(w, APPROVE, body, { ...HEADERS, cookie: await w.cookie(43) });
    expect([other.status, other.error]).toEqual([409, expect.stringContaining("not made for you")]);
    const { cutoff, digest } = body;
    const elsewhere = { org: "other", userId: 42, cutoff, digest };
    const list = await issueList(w.deps.app.listKey, elsewhere, Date.now());
    expect((await post(w, APPROVE, { ...body, list })).error).toContain("Load the page again");
    expect(links(w)).toEqual([]);
    const restarted = new PresenceObject(w.state, { SESSION_SECRET: "ef".repeat(32) });
    w.deps.presence = () => restarted;
    expect((await post(w, APPROVE, body)).message).toBe("Stored. New links: 1.");
  });

  test("older or no positions in a hand-made request cannot narrow the list the server judged", async () => {
    const w = await owners();
    const old = session({ id: "ws_old", task: "acme/old#1", intentKey: "old", startedAt: 900_000_000 });
    seedRun(w, old);
    const read = w.deps.fetch;
    w.deps.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      String(input instanceof Request ? input.url : input).endsWith("/repos/acme/old")
        ? Response.json(repo)
        : read(input, init)) as typeof fetch;
    const { entries } = JSON.parse((await ask(w)).text) as Report;
    expect(entries.find((e) => e.name === "acme/app")!.refusal).toBe("two_names");
    const body = await seen(w);
    const before = storage(w);
    // The reviewer's request: the time of now, no rows, and the digest recomputed for that.
    const forged = { cutoff: { at: Date.now(), rows: {} }, digest: body.digest, names: ["acme/app"] };
    expect(await post(w, APPROVE, forged)).toMatchObject({ status: 400 });
    // Beside a real list, what the request says about a cutoff is not read.
    const beside = { ...body, cutoff: forged.cutoff, acknowledged: [] };
    expect((await post(w, APPROVE, beside)).error).toContain("acme/app is not a proposed link");
    expect(storage(w)).toEqual(before);
  });

  test("a list made before a withdrawal of the name is refused", async () => {
    const w = await owners();
    const body = await seen(w);
    await post(w, APPROVE, body);
    later();
    await post(w, WITHDRAW, { id: 1 });
    later();
    const stale = await post(w, APPROVE, body);
    expect([stale.status, stale.error]).toEqual([409, expect.stringContaining("was withdrawn after this list")]);
    expect((await post(w, APPROVE, await seen(w))).message).toBe("Stored. New links: 1.");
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

  test("the page's refusal for a conflict says what to do", async () => {
    const w = await owners();
    await post(w, APPROVE, await seen(w));
    w.answer.repo = () => Response.json({ ...repo, id: 8 });
    const conflict = await post(w, APPROVE, await seen(w));
    expect(conflict.status).toBe(409);
    expect(conflict.error).toContain("already linked to another repository");
    expect(conflict.error).toContain("Withdraw that link first");
    expect((await ask(w, "/backfill")).text).toContain("For another repository than this");
    expect(links(w)).toHaveLength(1);
  });

  test("a withdrawn link stays, never applies, and can be approved again", async () => {
    const w = await owners();
    await post(w, APPROVE, await seen(w));
    const [link] = links(w) as [RepositoryLink];
    later();
    const answer = await post(w, WITHDRAW, { id: link.id });
    expect([answer.status, answer.message]).toEqual([200, "Links withdrawn: 1. They no longer apply."]);
    expect(answer.links).toContain("Withdrawn by ada (account 42)");
    const [gone] = links(w) as [RepositoryLink];
    expect(gone).toMatchObject({ id: link.id, withdrawnBy: 42, repo: link.repo });
    expect(appliesTo(gone, { provider: GITHUB, name: gone.name, table: "spend", position: null, at: gone.from })).toBe(
      false,
    );
    const before = storage(w);
    expect((await post(w, WITHDRAW, { id: link.id })).message).toBe("Already withdrawn. Nothing changed.");
    expect((await post(w, WITHDRAW, { id: 99 })).status).toBe(404);
    expect((await post(w, WITHDRAW, { id: "1" })).status).toBe(400);
    expect(storage(w)).toEqual(before);
    const page = (await ask(w, "/backfill")).text;
    expect(page).toContain('value="acme/app" data-unconfirmed="1" data-withdrawn="1" />');
    expect(page).toContain("Withdrawn before. Tick it only to link it again.");
    expect(page).not.toContain('id="tick"');
    await post(w, APPROVE, await seen(w));
    expect(links(w).map((l) => l.withdrawnAt === null)).toEqual([true, false]);
  });

  test("the page ticks nothing in doubt, counts the rest for one button, and shows what is stored", async () => {
    const w = await owners();
    const before = storage(w);
    const page = (await ask(w, "/backfill")).text;
    // Opening the page stores nothing and makes no table.
    expect(storage(w)).toEqual(before);
    expect(page).toContain('<input type="checkbox" name="link" value="acme/app" data-unconfirmed="1" />');
    expect(page).toContain("Tick all 1 not confirmed: I know these names always meant these repositories");
    expect(page).toContain('id="review">Approve<');
    w.answer.repo = () => Response.json({ ...repo, full_name: "acme/web" });
    const renamed = (await ask(w, "/backfill")).text;
    expect(renamed).toContain('value="acme/app" data-flagged="1" data-unconfirmed="1" />');
    expect(renamed).not.toContain('id="tick"');
    w.answer.repo = () => new Response("", { status: 404 });
    const refused = (await ask(w, "/backfill")).text;
    expect(refused).not.toContain('type="checkbox"');
    expect(refused).not.toContain('id="review"');
    w.answer.repo = () => new Response("", { status: 500 });
    expect((await ask(w, "/backfill")).text).not.toContain('id="review"');
    w.answer.repo = () => Response.json(repo);
    await post(w, APPROVE, await seen(w));
    const stored = (await ask(w, "/backfill")).text;
    expect(stored).toContain("<strong>Already stored</strong>");
    expect(stored).not.toContain('type="checkbox"');
    expect(stored).not.toContain('id="review"');
    expect(stored).toContain("Linked to <strong>acme/app</strong>,\nGitHub ID 7,");
    expect(stored).not.toContain("repo_");
    const soon = await ask(w, "/backfill", {}, "GET", true);
    expect(soon.status).toBe(429);
    expect(soon.text).toContain('data-withdraw="1"');
    expect(soon.text).toContain(`data-token="${CSRF}"`);
  });
});
