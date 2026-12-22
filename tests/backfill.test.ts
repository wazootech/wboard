import { describe, expect, test } from "bun:test";
import { decide, type Read, reportDigest, WHY } from "@/core/scm/backfill.ts";
import { collectNames, type NamedRecords, referenceName } from "@/core/scm/stored-names.ts";
import type { RepoId } from "@/core/scm/types.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import { storedNames } from "@/worker/stored-names.ts";
import { GITHUB } from "@/core/scm/github.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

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
const found: Read = { ok: true, id: "7", name: "acme/app", providerCreatedAt: 500 };
const names = new Map([["7", "acme/app"]]);
const judge = (over: Partial<NamedRecords> = {}, read: Read = found) => decide(record(over), read, names);

describe("what the backfill dry run proposes (#250)", () => {
  test("an older repository with nothing against it is linked, with what a person needs to judge it", () => {
    expect(judge({ runs: [{ repo: A, id: "7", count: 3 }], seen: [{ repo: A, id: "7" }] })).toEqual({
      name: "acme/app",
      uses: { runs: 2 },
      oldest: 1000,
      newest: 2000,
      decision: "link",
      id: "7",
      currentName: "acme/app",
      createdAt: 500,
      runs: 3,
      renamed: false,
      refusal: null,
      detail: null,
    });
  });

  test("a redirect is a rename, proposed with a flag; a change of case is not one", () => {
    expect(judge({}, { ...found, name: "acme/web" })).toMatchObject({ decision: "link", renamed: true });
    expect(judge({}, { ...found, name: "Acme/App" })).toMatchObject({ decision: "link", renamed: false });
  });

  const refusals: [string, Partial<NamedRecords>, Read][] = [
    ["not_visible", {}, { ok: false, why: "HTTP 404" }],
    ["read_failed", {}, { ok: false, why: "HTTP 500" }],
    ["not_read", {}, { ok: false, why: "not read" }],
    ["no_record_date", { undated: true }, found],
    ["no_record_date", { oldest: null }, found],
    ["no_created_date", {}, { ...found, providerCreatedAt: null }],
    // A name taken over: the repository that holds it now was made after the records.
    ["created_after_records", {}, { ...found, providerCreatedAt: 1500 }],
    ["created_after_records", {}, { ...found, providerCreatedAt: 1000 }],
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
    expect(entry.renamed).toBe(false);
    expect(WHY[entry.refusal!]).toBeTruthy();
  });

  test("runs that went to two repositories say which, and name only those this person could read", () => {
    const runs = [
      { repo: A, id: "7", count: 1 },
      { repo: B, id: "8", count: 2 },
    ];
    expect(judge({ runs }).detail).toBe(`Runs: acme/app: 1; a repository you were not shown (${B}): 2`);
  });

  test("the digest changes with any field of the list, and with what was left out", () => {
    const entry = judge();
    const list = { entries: [entry], cut: [] as string[], unreadable: {} };
    const digest = reportDigest(list);
    expect(reportDigest(structuredClone(list))).toBe(digest);
    for (const field of Object.keys(entry) as (keyof typeof entry)[]) {
      const changed = { ...entry, [field]: field === "uses" ? { runs: 3 } : "changed" };
      expect([field, reportDigest({ ...list, entries: [changed] })]).not.toEqual([field, digest]);
    }
    expect(reportDigest({ ...list, entries: [] })).not.toBe(digest);
    expect(reportDigest({ ...list, cut: ["x"] })).not.toBe(digest);
    expect(reportDigest({ ...list, unreadable: { runs: 1 } })).not.toBe(digest);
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

/** world holds one record of every kind, and a key-value part with a lease and a host run. */
function world() {
  const sql = memorySql();
  sql.exec("DELETE FROM delegations");
  const insert = (table: string, row: Record<string, string | number>) => {
    const columns = Object.keys(row);
    sql.exec(`CREATE TABLE IF NOT EXISTS ${table} (${columns.join(", ")})`);
    const marks = columns.map(() => "?").join(", ");
    sql.exec(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${marks})`, ...Object.values(row));
  };
  const json = JSON.stringify;
  const kv = new Map<string, unknown>();
  const store = {
    get: <T>(key: string) => kv.get(key) as T | undefined,
    list: <T>({ prefix, limit }: { prefix: string; limit?: number }) =>
      [...kv].filter(([key]) => key.startsWith(prefix)).slice(0, limit) as [string, T][],
  };
  sql.exec(
    `INSERT INTO delegations (id, work_item, status, delegator, expires_at, detail) VALUES (?, ?, ?, ?, ?, ?)`,
    "dlg_1",
    "acme/one#1",
    "granted",
    "p",
    0,
    json({ grantedAt: 100, granted: { repo: "Acme/One" } }),
  );
  return { sql, kv, store, insert, json };
}

describe("collecting stored names (#250)", () => {
  test("every kind of record counts its names, with the oldest and newest time", () => {
    const w = world();
    w.insert("sessions", { task: "acme/one#2", started_at: 50, detail: w.json({ done: "not a link" }) });
    w.insert("spend", { task: "acme/one#2", started_at: 60, detail: "{}" });
    const pull = "https://github.com/acme/two/pull/3";
    w.insert("verdicts", { work_item: "acme/one#2", pull_request: pull, recorded_at: 300, detail: "{}" });
    w.insert("seals", { captured_at: 200, detail: w.json({ scopes: [{ repository: "acme/two" }] }) });
    const envelope = w.json({ detail: { repository: "acme/three" } });
    w.insert("events", { work_item: "acme/one#1", recorded_at: 400, envelope });
    w.insert("messages", { sender: "session:ws_1", recipient: "task:acme/four#1", created_at: 500 });
    w.insert("seal_waivers", { signed_at: 600, detail: w.json({ scopes: ["acme/five"] }) });
    w.kv.set("records", [{ task: "acme/six#1", claimedAt: 700 }]);
    w.kv.set("hostrun:ws_2", { run: { task: "acme/seven#1" }, sentAt: 800 });
    const { names: listed, cut, unreadable } = storedNames(w.sql, w.store);
    expect({ cut, unreadable }).toEqual({ cut: [], unreadable: {} });
    expect(listed.map((n) => [n.name, n.uses, n.oldest, n.newest])).toEqual([
      ["acme/five", { waivers: 1 }, 600, 600],
      ["acme/four", { messages: 1 }, 500, 500],
      ["acme/one", { delegations: 1, runs: 1, spend: 1, verdicts: 1, events: 1 }, 50, 400],
      ["acme/seven", { host_runs: 1 }, 800, 800],
      ["acme/six", { presence: 1 }, 700, 700],
      ["acme/three", { events: 1 }, 400, 400],
      ["acme/two", { verdicts: 1, seals: 1 }, 200, 300],
    ]);
  });

  test("a record that cannot be read or has no date is said, never dropped quietly", () => {
    const w = world();
    w.insert("sessions", { task: "acme", started_at: 50, detail: "{" });
    w.insert("seal_waiver_revocations", { detail: w.json({ scopes: ["acme/one"] }) });
    const report = storedNames(w.sql, w.store);
    expect(report.unreadable).toEqual({ runs: 1 });
    expect(report.names[0]).toMatchObject({ name: "acme/one", oldest: 100, undated: true });
  });

  test("a list cut at either bound says so", () => {
    const w = world();
    w.insert("sessions", { task: "acme/two#1", started_at: 1, detail: "{}" });
    w.insert("sessions", { task: "acme/three#1", started_at: 2, detail: "{}" });
    const rows = storedNames(w.sql, w.store, { records: 1, names: 10 });
    expect(rows.cut).toEqual(["sessions: only the oldest 1 records were read"]);
    expect(rows.names.map((n) => n.name)).toEqual(["acme/one", "acme/two"]);
    const few = storedNames(w.sql, w.store, { records: 10, names: 2 });
    expect(few.cut).toEqual(["names: only the first 2 of 3 are listed"]);
    expect(few.names).toHaveLength(2);
  });

  test("the registry's runs and name periods come with each name", () => {
    const w = world();
    const registry = new RepositoryRegistry(w.sql, () => 10);
    const see = (id: string, runId: string) =>
      registry.record({
        provider: GITHUB,
        id,
        name: "Acme/One",
        askedName: "ACME/one",
        runId,
        readAt: 10,
        providerCreatedAt: null,
      });
    const [a, b] = [see("7", "ws_1"), see("8", "ws_2")];
    see("7", "ws_3");
    const [entry] = storedNames(w.sql, w.store).names;
    const by = <T extends { id: string }>(list: T[]) => list.toSorted((x, y) => x.id.localeCompare(y.id));
    expect(by(entry!.runs)).toEqual([
      { repo: a.repo, id: "7", count: 2 },
      { repo: b.repo, id: "8", count: 1 },
    ]);
    expect(by(entry!.seen)).toEqual([
      { repo: a.repo, id: "7" },
      { repo: b.repo, id: "8" },
    ]);
  });
});
