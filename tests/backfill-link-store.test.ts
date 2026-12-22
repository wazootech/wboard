import { describe, expect, setSystemTime, test, afterEach } from "bun:test";
import { GITHUB } from "@/core/scm/github.ts";
import { appliesTo, type LinkedRecord, type ProposedLink, type RepositoryLink } from "@/core/scm/link.ts";
import { approveLinks, LinkConflict, withdrawLink } from "@/worker/link-store.ts";
import { owners, storage } from "./fixtures/backfill-world.ts";
import { APPROVE, events, links, log, post, seen, WITHDRAW } from "./fixtures/backfill-links.ts";

afterEach(() => void setSystemTime());

describe("the stored repository links (#250)", () => {
  const profile = "prof_00000000-0000-4000-8000-000000000009";
  const proposal = (name: string, providerId: string, from: number, provider = GITHUB): ProposedLink => ({
    provider,
    name,
    providerId,
    providerCreatedAt: 0,
    currentName: name,
    from,
    flags: [],
  });
  const approval = (at: number, ...links: ProposedLink[]) => ({
    cutoff: { at, rows: {} },
    digest: "d",
    by: { userId: 9, login: "bob" },
    links,
  });

  test("another repository for an overlapping period is refused, and the whole list with it", async () => {
    const w = await owners();
    await post(w, APPROVE, await seen(w));
    const [first] = links(w) as [RepositoryLink];
    const { from, to } = first;
    const before = storage(w);
    const clash = approval(to + 10, proposal("acme/new", "11", to), proposal("acme/app", "8", to));
    expect(() => approveLinks(log(w), clash, profile)).toThrow(LinkConflict);
    expect(storage(w)).toEqual(before);
    // The same repository for a longer period adds a row and rewrites none.
    expect(approveLinks(log(w), approval(to + 10, proposal("acme/app", "7", from)), profile)).toBe(1);
    expect(links(w).map((l) => [l.id, l.repo, l.to])).toEqual([
      [2, first.repo, to + 10],
      [1, first.repo, to],
    ]);
    // Another repository for a later period is no conflict.
    expect(approveLinks(log(w), approval(to + 100, proposal("acme/app", "8", to + 100)), profile)).toBe(1);
    // Withdrawing one ends every link of that name and repository, and no other.
    const answer = await post(w, WITHDRAW, { id: 1 });
    expect(answer.message).toBe("Links withdrawn: 2. They no longer apply.");
    expect(links(w).map((l) => [l.id, l.withdrawnAt === null])).toEqual([
      [3, true],
      [2, false],
      [1, false],
    ]);
    expect(JSON.parse(events(w).at(-1)!.envelope).detail).toEqual({
      decision: "repository_link_withdrawn",
      repository_id: first.repo,
      links: 2,
    });
  });

  test("one name on two instances is two links, and withdrawing one leaves the other", async () => {
    const w = await owners();
    const ghe = { kind: "github", instance: "ghe.example.com" };
    const two = approval(100, proposal("acme/app", "7", 1), proposal("acme/app", "7", 1, ghe));
    expect(approveLinks(log(w), two, profile)).toBe(2);
    const [other, first] = links(w) as [RepositoryLink, RepositoryLink];
    expect([first.instance, other.instance]).toEqual(["github.com", "ghe.example.com"]);
    expect(other.repo).not.toBe(first.repo);
    // Another repository under the name on one instance does not clash with the link on the other.
    const third = { kind: "github", instance: "third.example.com" };
    expect(approveLinks(log(w), approval(100, proposal("acme/app", "8", 1, third)), profile)).toBe(1);
    expect(withdrawLink(log(w), first.id, { userId: 9, login: "bob" }, profile)).toBe(1);
    expect(links(w).map((l) => [l.instance, l.withdrawnAt === null])).toEqual([
      ["third.example.com", true],
      ["ghe.example.com", true],
      ["github.com", false],
    ]);
  });

  test("a link applies only to a record of its provider that the approved list judged", async () => {
    const w = await owners();
    approveLinks(
      log(w),
      { ...approval(100, proposal("acme/app", "7", 10)), cutoff: { at: 100, rows: { events: 5 } } },
      profile,
    );
    const [link] = links(w) as [RepositoryLink];
    const record: LinkedRecord = { provider: GITHUB, name: "acme/app", table: "events", position: 5, at: 50 };
    const applies = (over: Partial<LinkedRecord>) => appliesTo(link, { ...record, ...over });
    expect([{}, { at: 10 }, { at: 100 }, { position: 1 }].map(applies)).toEqual([true, true, true, true]);
    // Stored late with an old date: after the last row judged, without a position, or in a table the list never saw.
    expect([{ position: 6 }, { position: null }, { table: "verdicts" as const }].map(applies)).toEqual([
      false,
      false,
      false,
    ]);
    expect(applies({ name: "acme/other" })).toBe(false);
    expect([{ at: 9 }, { at: 101 }, { at: null }].map(applies)).toEqual([false, false, false]);
    for (const table of ["spend", "messages", "records", "hostrun"] as const)
      expect(applies({ table, position: null })).toBe(true);
    for (const provider of [
      { ...GITHUB, instance: "ghe.example.com" },
      { ...GITHUB, kind: "gitlab" },
    ])
      expect(applies({ provider })).toBe(false);
  });

  test("the table refuses a delete, a replacing insert, and any change but one withdrawal", async () => {
    const w = await owners();
    await post(w, APPROVE, await seen(w));
    const refused = (sql: string) => expect(() => w.sql.exec(sql)).toThrow("append-only");
    refused("DELETE FROM repository_links");
    const copy = `INSERT OR REPLACE INTO repository_links SELECT * FROM repository_links`;
    refused(copy);
    const approved = "id, kind, instance, name, repo_id, provider_id, repo_name, from_at, to_at, rows, flags";
    for (const column of `${approved}, approved_by, approved_login, approved_at, digest`.split(", "))
      refused(`UPDATE repository_links SET ${column} = ${column}`);
    await post(w, WITHDRAW, { id: 1 });
    for (const change of ["withdrawn_at = NULL", "withdrawn_at = 1", "withdrawn_by = 1", "withdrawn_login = 'eve'"])
      refused(`UPDATE repository_links SET ${change}`);
  });
});
