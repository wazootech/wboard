import { GITHUB, GITHUB_RULES, referenceName } from "@/core/scm/github.ts";
import { bindingKey } from "@/core/scm/repository.ts";
import { describe, expect, test } from "bun:test";
import { type Approved, reportDigest } from "@/core/scm/backfill-digest.ts";
import { type Read, whyOf } from "@/core/scm/backfill-refusal.ts";
import { decideAll } from "@/core/scm/backfill.ts";
import type { RepoId } from "@/core/scm/types.ts";
import { collectNames, type NamedRecords } from "@/core/scm/stored-names.ts";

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
  decideAll({ names: [record(over)], known }, [read], GITHUB_RULES)[0]!;
const confirmed = { runs: [{ repo: A, id: "7", count: 3 }], seen: [{ repo: A, id: "7" }] };
/** since is a registry that first recorded ID 7 under `name` at `first`. */
const key = bindingKey({ provider: GITHUB, id: "7" });
const since = (first: number, name = "acme/app") => ({ [key]: [{ name, first, last: first }] });

describe("what the backfill dry run proposes (#250)", () => {
  test("an older repository with nothing against it is linked, with what a person needs to judge it", () => {
    expect(judge(confirmed, found, since(1000))).toEqual({
      provider: GITHUB,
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
      confirmedSince: 1000,
      refusal: null,
      detail: null,
    });
  });

  test("a redirect is flagged; a change of case is not one", () => {
    const moved = judge(confirmed, { ...found, name: "acme/web" }, since(1000));
    expect(moved).toMatchObject({ decision: "link", flags: ["renamed"] });
    expect(judge(confirmed, { ...found, name: "Acme/App" }, since(1000)).flags).toEqual([]);
  });

  test("evidence starts at its earliest under this name; another name's earlier evidence does not count", () => {
    const spans = [
      { name: "acme/web", first: 1, last: 2 },
      { name: "acme/app", first: 1500, last: 1500 },
      { name: "acme/app", first: 900, last: 900 },
    ];
    expect(judge({}, found, { [key]: spans })).toMatchObject({ flags: [], confirmedSince: 900 });
  });

  test("the registry confirms a link only back to where its evidence starts", () => {
    expect(judge()).toMatchObject({ flags: ["unconfirmed"], confirmedSince: null });
    expect(judge({}, found, since(1000, "acme/web")).refusal).toBe("other_name");
    // The name was deleted, ID 7 was renamed to it, and one run started under it later.
    const late = judge({ runs: [{ repo: A, id: "7", count: 1 }] }, found, since(1001));
    expect(late).toMatchObject({ decision: "link", runs: 1, flags: ["confirmed_since"], confirmedSince: 1001 });
    // Two names swapped, with runs only after the swap: both look right today.
    const names = ["acme/app", "acme/web"].map((name, i) =>
      record({ name, newest: 1100, runs: [{ repo: A, id: String(7 + i), count: 1 }] }),
    );
    const known = {
      [key]: [{ name: "acme/app", first: 1200, last: 1200 }],
      [bindingKey({ provider: GITHUB, id: "8" })]: [{ name: "acme/web", first: 1200, last: 1200 }],
    };
    const reads = names.map((n, i): Read => ({
      ...found,
      ok: true,
      id: String(7 + i),
      name: n.name,
      providerCreatedAt: 0,
    }));
    expect(decideAll({ names, known }, reads, GITHUB_RULES).map((e) => e.flags)).toEqual([
      ["confirmed_since"],
      ["confirmed_since"],
    ]);
  });

  const refusals: [string, Partial<NamedRecords>, Read][] = [
    ["not_visible", {}, { ok: false, reason: "not_visible", why: "" }],
    ["signed_out", {}, { ok: false, reason: "signed_out", why: "" }],
    ["forbidden", {}, { ok: false, reason: "forbidden", why: "" }],
    ["rate_limited", {}, { ok: false, reason: "rate_limited", why: "" }],
    ["rate_limited", {}, { ok: false, reason: "rate_limited", why: "" }],
    ["legal", {}, { ok: false, reason: "legal", why: "" }],
    ["read_failed", {}, { ok: false, reason: "read_failed", why: "" }],
    ["not_read", {}, { ok: false, reason: "not_read" }],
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
    expect(whyOf("GitHub")[entry.refusal!]).toBeTruthy();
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
    const known = (first: number, last: number) => ({ [key]: [{ name: "acme/web", first, last }] });
    expect(judge({}, found, known(1500, 1600))).toMatchObject({
      refusal: "other_name",
      detail:
        "Records: acme/app 1970-01-01 to 1970-01-01; wboard recorded acme/web 1970-01-01 to 1970-01-01. GitHub gives acme/app as its current name.",
    });
    expect(judge({}, found, known(2000, 3000)).refusal).toBe("other_name");
    expect(judge({}, found, known(2001, 3000)).decision).toBe("link");
    expect(judge({}, found, known(1, 999)).decision).toBe("link");
    expect(judge({}, found, { [bindingKey({ provider: GITHUB, id: "8" })]: known(1500, 1600)[key]! }).decision).toBe(
      "link",
    );
  });

  test("a deleted name and a repository later renamed to it, both used then, are both refused", () => {
    // acme/app was another repository, since deleted. acme/web was ID 7, which was then renamed to acme/app.
    const days = 86_400_000;
    const names = [
      record({ oldest: days, newest: 3 * days }),
      record({ name: "acme/web", oldest: 2 * days, newest: 4 * days }),
    ];
    const entries = decideAll({ names, known: {} }, [found, found], GITHUB_RULES);
    const app = "acme/app 1970-01-02 to 1970-01-04";
    const web = "acme/web 1970-01-03 to 1970-01-05";
    const redirect = "GitHub redirects acme/web to acme/app.";
    expect(entries.map((e) => [e.name, e.decision, e.refusal, e.detail])).toEqual([
      ["acme/app", "refused", "two_names", `Records: ${app}; ${web}. ${redirect}`],
      ["acme/web", "refused", "two_names", `Records: ${web}; ${app}. ${redirect}`],
    ]);
  });

  test("two names for one repository at different times are linked, each with a flag", () => {
    const names = [record(), record({ name: "acme/web", oldest: 3000, newest: 4000 })];
    const entries = decideAll({ names, known: {} }, [found, found], GITHUB_RULES);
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
