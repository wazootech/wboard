import { describe, expect, test } from "bun:test";
import { type Approved, reportDigest } from "@/core/scm/backfill-digest.ts";
import { decideAll, type Read, WHY } from "@/core/scm/backfill.ts";
import type { RepoId } from "@/core/scm/types.ts";
import { collectNames, type NamedRecords, referenceName } from "@/core/scm/stored-names.ts";

const A = "repo_00000000-0000-4000-8000-00000000000a" as RepoId;
const B = "repo_00000000-0000-4000-8000-00000000000b" as RepoId;
const record = (over: Partial<NamedRecords> = {}): NamedRecords => ({
  name: "acme/app",
  uses: { runs: 2 },
  oldest: 1000,
  newest: 2000,
  undated: false,
  runs: [],
  seen: [],
  ...over,
});
const found: Read = { ok: true, id: "7", name: "acme/app", providerCreatedAt: 0 };
type Known = Parameters<typeof decideAll>[0]["known"];
const judge = (over: Partial<NamedRecords> = {}, read: Read = found, known: Known = {}) =>
  decideAll({ names: [record(over)], known }, [read])[0]!;
const confirmed = { runs: [{ repo: A, id: "7", count: 3 }], seen: [{ repo: A, id: "7" }] };

describe("what the backfill dry run proposes (#250)", () => {
  test("an older repository with nothing against it is linked, with what a person needs to judge it", () => {
    expect(judge(confirmed)).toEqual({
      name: "acme/app",
      uses: { runs: 2 },
      oldest: 1000,
      newest: 2000,
      decision: "link",
      id: "7",
      currentName: "acme/app",
      createdAt: 0,
      runs: 3,
      flags: [],
      refusal: null,
      detail: null,
    });
  });

  test("a link carries its risks: no run to confirm it, or a redirect; a change of case is not one", () => {
    expect(judge().flags).toEqual(["unconfirmed"]);
    expect(judge(confirmed, { ...found, name: "acme/web" })).toMatchObject({ decision: "link", flags: ["renamed"] });
    expect(judge(confirmed, { ...found, name: "Acme/App" }).flags).toEqual([]);
  });

  const refusals: [string, Partial<NamedRecords>, Read][] = [
    ["not_visible", {}, { ok: false, why: "HTTP 404" }],
    ["signed_out", {}, { ok: false, why: "HTTP 401" }],
    ["forbidden", {}, { ok: false, why: "HTTP 403" }],
    ["rate_limited", {}, { ok: false, why: "HTTP 429" }],
    ["legal", {}, { ok: false, why: "HTTP 451" }],
    ["read_failed", {}, { ok: false, why: "HTTP 500" }],
    ["not_read", {}, { ok: false, why: "not read" }],
    ["no_record_date", { undated: true }, found],
    ["no_record_date", { oldest: null }, found],
    ["no_created_date", {}, { ...found, providerCreatedAt: null }],
    // A name taken over: the repository that holds it now was made after the records.
    ["created_after_records", {}, { ...found, providerCreatedAt: 1500 }],
    // Created in the same second as the oldest record: it may be later than the record.
    ["created_after_records", { oldest: 1500 }, { ...found, providerCreatedAt: 1000 }],
    [
      "runs_split",
      {
        runs: [
          { repo: A, id: "7", count: 1 },
          { repo: B, id: "8", count: 2 },
        ],
      },
      found,
    ],
    ["runs_disagree", { runs: [{ repo: B, id: "8", count: 2 }] }, found],
    ["seen_disagrees", { seen: [{ repo: B, id: "8" }] }, found],
  ];
  test.each(refusals)("%s is refused, with nothing from GitHub", (refusal, over, read) => {
    const entry = judge(over, read);
    expect(entry).toMatchObject({ decision: "refused", refusal, id: null, currentName: null, createdAt: null });
    expect(entry.flags).toEqual([]);
    expect(WHY[entry.refusal!]).toBeTruthy();
  });

  test("a repository created the second before the oldest record is linked", () => {
    expect(judge({ oldest: 2000 }, { ...found, providerCreatedAt: 1000 }).decision).toBe("link");
  });

  test("runs that went to two repositories say which, and name only those this person could read", () => {
    const runs = [
      { repo: A, id: "7", count: 1 },
      { repo: B, id: "8", count: 2 },
    ];
    expect(judge({ runs }).detail).toBe(`Runs: acme/app: 1; a repository you were not shown (${B}): 2`);
  });

  test("a repository known by another name at the time of the records is refused", () => {
    const known = (first: number, last: number) => ({ "7": [{ name: "acme/web", first, last }] });
    expect(judge({}, found, known(1500, 1600))).toMatchObject({
      refusal: "other_name",
      detail: "Also known as acme/web",
    });
    expect(judge({}, found, known(2000, 3000)).refusal).toBe("other_name");
    expect(judge({}, found, known(2001, 3000)).decision).toBe("link");
    expect(judge({}, found, known(1, 999)).decision).toBe("link");
    expect(judge({}, found, { "8": known(1500, 1600)["7"] }).decision).toBe("link");
  });

  test("a deleted name and a repository later renamed to it, both used then, are both refused", () => {
    // acme/app was another repository, since deleted. acme/web was ID 7, which was then renamed to acme/app.
    const names = [record(), record({ name: "acme/web", oldest: 1500, newest: 2500 })];
    const entries = decideAll({ names, known: {} }, [found, found]);
    expect(entries.map((e) => [e.name, e.decision, e.refusal, e.detail])).toEqual([
      ["acme/app", "refused", "two_names", "Also stored as acme/web"],
      ["acme/web", "refused", "two_names", "Also stored as acme/app"],
    ]);
  });

  test("two names for one repository at different times are linked, each with a flag", () => {
    const names = [record(), record({ name: "acme/web", oldest: 3000, newest: 4000 })];
    const entries = decideAll({ names, known: {} }, [found, found]);
    expect(entries.map((e) => [e.decision, e.flags])).toEqual([
      ["link", ["shared", "unconfirmed"]],
      ["link", ["renamed", "shared", "unconfirmed"]],
    ]);
  });

  test("the digest changes with what would be stored, and not with counts or newer records", () => {
    const entry = judge();
    const list: Approved = {
      org: "acme",
      cutoff: { at: 1, rows: { events: 2 } },
      cut: [],
      unreadable: {},
      entries: [entry],
    };
    const digest = reportDigest(list);
    expect(reportDigest(structuredClone(list))).toBe(digest);
    const changes = { name: "a/b", id: "8", currentName: "a/b", createdAt: 1, oldest: 1, flags: [], refusal: "legal" };
    for (const [field, value] of Object.entries(changes)) {
      const changed = { ...list, entries: [{ ...entry, [field]: value }] };
      expect([field, reportDigest(changed)]).not.toEqual([field, digest]);
    }
    const others: Partial<Approved>[] = [
      { org: "other" },
      { cutoff: { at: 2, rows: { events: 2 } } },
      { cutoff: { at: 1, rows: { events: 3 } } },
      { cut: ["x"] },
      { unreadable: { runs: 1 } },
      { entries: [] },
    ];
    for (const other of others) expect(reportDigest({ ...list, ...other })).not.toBe(digest);
    const same = { ...entry, uses: { runs: 9 }, newest: 9999, runs: 5, detail: "x" };
    expect(reportDigest({ ...list, entries: [same] })).toBe(digest);
  });
});

describe("what counts as a stored name (#250)", () => {
  test("work items, pull requests, task addresses and repository fields", () => {
    expect(referenceName("Acme/App#12")).toBe("acme/app");
    expect(referenceName("task:acme/.github#1")).toBe("acme/.github");
    expect(referenceName("https://github.com/Acme/App/pull/5#discussion_r1")).toBe("acme/app");
    expect(referenceName("https://example.com/acme/app/pull/5")).toBeUndefined();
    expect(referenceName("see acme/app#1")).toBeUndefined();
    expect(referenceName("acme/..#1")).toBeUndefined();
    const read = { names: new Set<string>(), unreadable: false };
    const value = { granted: { repo: "acme/a" }, scopes: [{ repository: "acme/b" }], branch: "feat/x" };
    collectNames({ ...value, body: "acme/c#1", why: "acme/d#1", waiver: { scopes: ["acme/e"] } }, read);
    expect([...read.names]).toEqual(["acme/a", "acme/b", "acme/e"]);
    expect(read.unreadable).toBe(false);
    collectNames({ repo: "not a name" }, read);
    expect(read.unreadable).toBe(true);
  });
});
