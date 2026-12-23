import { describe, expect, test } from "bun:test";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import { storedNames } from "@/worker/stored-names.ts";
import { decideAll } from "@/core/scm/backfill.ts";
import { GITHUB, GITHUB_RULES } from "@/core/scm/github.ts";
import { bindingKey } from "@/core/scm/repository.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

/** key is how the registry files a GitHub ID. */
const key = (id: string) => bindingKey({ provider: GITHUB, id });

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
    list: <T>({ prefix, limit, startAfter = "" }: { prefix: string; limit?: number; startAfter?: string }) =>
      [...kv]
        .filter(([key]) => key.startsWith(prefix) && key > startAfter)
        .toSorted(([a], [b]) => (a < b ? -1 : 1))
        .slice(0, limit) as [string, T][],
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
  test("every kind of record counts its names, with the oldest and newest time", async () => {
    const w = world();
    w.insert("sessions", { task: "acme/one#2", started_at: 50, detail: w.json({ done: "not a link" }) });
    w.insert("spend", { session: "ws_1", task: "acme/one#2", started_at: 60, detail: "{}" });
    const pull = "https://github.com/acme/two/pull/3";
    w.insert("verdicts", { work_item: "acme/one#2", pull_request: pull, recorded_at: 300, detail: "{}" });
    w.insert("seals", { captured_at: 200, detail: w.json({ scopes: [{ repository: "acme/two" }] }) });
    const envelope = w.json({ detail: { repository: "acme/three" } });
    w.insert("events", { work_item: "acme/one#1", recorded_at: 400, envelope });
    w.insert("messages", { id: "msg_1", sender: "session:ws_1", recipient: "task:acme/four#1", created_at: 500 });
    w.insert("seal_waivers", { signed_at: 600, detail: w.json({ scopes: ["acme/five"] }) });
    w.kv.set("records", [{ task: "acme/six#1", claimedAt: 700 }]);
    w.kv.set("hostrun:ws_2", { run: { task: "acme/seven#1" }, sentAt: 800 });
    const { names: listed, cut, unreadable } = await storedNames(w.sql, w.store);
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

  test("wboard's own repository ID beside the name is not an unreadable name, and a broken one is", async () => {
    const id = "repo_0b0e8f5e-1111-4222-8333-444455556666";
    const read = async (repo: string) => {
      const w = world();
      const ref = { repo, binding: { provider: GITHUB, id: "7" } };
      const item = { repo: ref, kind: "issue", id: "1" };
      w.insert("verdicts", {
        work_item: "acme/one#1",
        recorded_at: 60,
        pull_request: "",
        detail: w.json({ changeRef: item }),
      });
      const scopes = [{ repository: "acme/one", repositoryRef: ref }];
      w.insert("seals", { captured_at: 70, detail: w.json({ scopes }) });
      // A live run's lease holds the ID alone.
      w.kv.set("records", [{ task: "acme/one#1", claimedAt: 80, repo }]);
      const { names, unreadable } = await storedNames(w.sql, w.store);
      return { names: names.map((n) => n.name), unreadable };
    };
    expect(await read(id)).toEqual({ names: ["acme/one"], unreadable: {} });
    const all = { verdicts: 1, seals: 1, presence: 1 };
    for (const broken of ["repo_1", `${id}0`, id.toUpperCase(), "acme"])
      expect(await read(broken)).toEqual({ names: ["acme/one"], unreadable: all });
  });

  test("a record that cannot be read or has no date is said, never dropped quietly", async () => {
    const w = world();
    w.insert("sessions", { task: "acme", started_at: 50, detail: "{" });
    w.insert("seal_waiver_revocations", { detail: w.json({ scopes: ["acme/one"] }) });
    const report = await storedNames(w.sql, w.store);
    expect(report.unreadable).toEqual({ runs: 1 });
    expect(report.names[0]).toMatchObject({ name: "acme/one", oldest: 100, undated: true });
  });

  test("a list cut at either bound says so", async () => {
    const w = world();
    w.insert("sessions", { task: "acme/two#1", started_at: 1, detail: "{}" });
    w.insert("sessions", { task: "acme/three#1", started_at: 2, detail: "{}" });
    const rows = await storedNames(w.sql, w.store, { limits: { records: 1, names: 10 } });
    expect(rows.cut).toEqual(["sessions: only 1 records were read"]);
    expect(rows.names.map((n) => n.name)).toEqual(["acme/one", "acme/two"]);
    const few = await storedNames(w.sql, w.store, { limits: { records: 10, names: 2 } });
    expect(few.cut).toEqual(["names: only the first 2 of 3 are listed"]);
    expect(few.names).toHaveLength(2);
  });

  test("the registry's runs and name periods come with each name", async () => {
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
    // Another provider's repository under the same name says nothing about a GitHub one.
    registry.record({
      provider: { kind: "gitlab", instance: "gitlab.com" },
      id: "9",
      name: "acme/one",
      askedName: "acme/one",
      runId: "ws_4",
      readAt: 10,
      providerCreatedAt: null,
    });
    const {
      names: [entry],
      known,
    } = await storedNames(w.sql, w.store);
    const by = <T extends { id: string }>(list: T[]) => list.toSorted((x, y) => x.id.localeCompare(y.id));
    expect(by(entry!.runs)).toEqual([
      { repo: a.repo, id: "7", count: 2 },
      { repo: b.repo, id: "8", count: 1 },
    ]);
    expect(by(entry!.seen)).toEqual([
      { repo: a.repo, id: "7" },
      { repo: b.repo, id: "8" },
    ]);
    expect(Object.keys(known).sort()).toEqual([key("7"), key("8")]);
    expect(known[key("8")]).toContainEqual({ name: "acme/one", first: 10, last: 10 });
  });

  test("records past one page are all counted, and other requests get a turn between pages", async () => {
    const w = world();
    for (let i = 1; i <= 450; i++) w.insert("sessions", { task: "acme/two#1", started_at: i, detail: "{}" });
    for (let i = 1; i <= 250; i++) w.kv.set(`hostrun:ws_${i}`, { run: { task: "acme/two#1" }, sentAt: i });
    let turns = 0;
    let done = false;
    const other = () => {
      if (done) return;
      turns++;
      setTimeout(other, 0);
    };
    setTimeout(other, 0);
    const { names, cut } = await storedNames(w.sql, w.store);
    done = true;
    expect(cut).toEqual([]);
    expect(names.find((n) => n.name === "acme/two")!.uses).toEqual({ runs: 450, host_runs: 250 });
    expect(turns).toBeGreaterThanOrEqual(3);
  });

  test("records after the cutoff are left out, and a replaced row is neither lost nor counted twice", async () => {
    const w = world();
    w.sql.exec("CREATE TABLE spend (session TEXT PRIMARY KEY, task TEXT, started_at INTEGER, detail TEXT)");
    const spend = (id: string, task: string, at: number) =>
      w.sql.exec("INSERT OR REPLACE INTO spend VALUES (?, ?, ?, '{}')", id, task, at);
    spend("a", "acme/two#1", 5);
    spend("b", "acme/two#1", 6);
    w.insert("sessions", { task: "acme/two#1", started_at: 7, detail: "{}" });
    const { cutoff } = await storedNames(w.sql, w.store);
    expect(cutoff.rows).toEqual({ delegations: 1, sessions: 1 });
    // A later reading replaces a row, which moves it to the end of its table.
    spend("a", "acme/two#1", 5);
    spend("c", "acme/later#1", cutoff.at + 1);
    w.insert("sessions", { task: "acme/later#1", started_at: 1, detail: "{}" });
    w.kv.set("records", [{ task: "acme/later#2", claimedAt: cutoff.at + 1 }]);
    w.kv.set("hostrun:ws_9", { run: { task: "acme/later#3" }, sentAt: cutoff.at + 1 });
    const { names } = await storedNames(w.sql, w.store, { cutoff });
    expect(names.map((n) => n.name)).toEqual(["acme/one", "acme/two"]);
    expect(names[1]!.uses).toEqual({ spend: 2, runs: 1 });
  });

  test("every registry run and period is read, past one page, each period with its own span", async () => {
    const w = world();
    let at = 0;
    const registry = new RepositoryRegistry(w.sql, () => at);
    const see = (name: string, asked: string, when: number) => {
      at = when;
      const sighting = { provider: GITHUB, id: "7", name, askedName: asked, runId: `ws_${when}`, readAt: when };
      registry.record({ ...sighting, providerCreatedAt: null });
    };
    // 450 runs, and names that change each time, so both registry tables run past a page.
    for (let i = 1; i <= 450; i++) see(i % 2 ? "acme/one" : "acme/b", "acme/one", i);
    see("acme/c", "acme/asked", 1000);
    let [turns, done] = [0, false];
    const other = () => void (done || (turns++, setTimeout(other, 0)));
    setTimeout(other, 0);
    const { names, known } = await storedNames(w.sql, w.store);
    done = true;
    // The records here fit one page each, so these turns are the registry's.
    expect(turns).toBeGreaterThanOrEqual(4);
    expect(names[0]!.runs).toMatchObject([{ id: "7", count: 450 }]);
    const spans = (name: string) => known[key("7")]!.filter((k) => k.name === name).map((k) => [k.first, k.last]);
    expect(spans("acme/c")).toEqual([[1000, 1000]]);
    expect(spans("acme/asked")).toEqual([[1000, 1000]]);
    // The run rows give one span, and each of the 225 times it was seen as acme/b is its own.
    expect(spans("acme/b")).toHaveLength(225);
    expect(spans("acme/one")).toContainEqual([1, 450]);
    expect(spans("acme/one")).toContainEqual([449, 449]);
  });

  test("registry rows after the cutoff are left out, and a period seen again ends at the cutoff", async () => {
    const w = world();
    let at = 0;
    const registry = new RepositoryRegistry(w.sql, () => at);
    const see = (name: string, when: number) => {
      at = when;
      const sighting = { provider: GITHUB, id: "7", name, askedName: name, runId: `ws_${when}`, readAt: when };
      registry.record({ ...sighting, providerCreatedAt: null });
    };
    see("acme/one", 10);
    const { cutoff } = await storedNames(w.sql, w.store);
    const before = await storedNames(w.sql, w.store, { cutoff: { ...cutoff, at: 20 } });
    see("acme/one", 30);
    see("acme/two", 40);
    const after = await storedNames(w.sql, w.store, { cutoff: { ...cutoff, at: 20 } });
    expect(after.known[key("7")]).toContainEqual({ name: "acme/one", first: 10, last: 20 });
    expect(after.known[key("7")]!.map((k) => k.name)).toEqual(["acme/one", "acme/one"]);
    expect(after.names[0]!.runs).toEqual(before.names[0]!.runs);
  });

  test("a spend row dated in the future makes the list incomplete", async () => {
    const w = world();
    w.sql.exec("CREATE TABLE spend (session TEXT PRIMARY KEY, task TEXT, started_at INTEGER, detail TEXT)");
    w.sql.exec("INSERT INTO spend VALUES ('a', 'acme/two#1', ?, '{}')", Date.now() + 60_000);
    const { cut, names } = await storedNames(w.sql, w.store);
    expect(cut).toEqual(["spend: 1 records are dated in the future and were not read"]);
    expect(names.map((n) => n.name)).toEqual(["acme/one"]);
  });

  test("the registry vouches from the start of the run it recorded, or else 10 seconds before its row", async () => {
    const w = world();
    let at = 0;
    const registry = new RepositoryRegistry(w.sql, () => at);
    const see = (id: string, name: string, runId: string, when: number) => {
      at = when;
      const sighting = { provider: GITHUB, id, name, askedName: name, runId, readAt: when };
      registry.record({ ...sighting, providerCreatedAt: null });
    };
    see("7", "acme/one", "ws_none", 50_000);
    w.sql.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, task TEXT, started_at INTEGER, detail TEXT)");
    w.sql.exec("INSERT INTO sessions VALUES ('ws_1', 'acme/two#1', 20000, '{}')");
    see("8", "acme/two", "ws_1", 23_000);
    const { names, known } = await storedNames(w.sql, w.store);
    const from = (id: string) => known[key(id)]!.flatMap((k) => (k.from === undefined ? [] : [[k.first, k.from]]));
    expect(from("7")).toEqual([[50_000, 40_000]]);
    expect(from("8")).toEqual([[23_000, 20_000]]);
    // So a name first used by that run is confirmed back to it.
    const read = { ok: true as const, id: "8", name: "acme/two", providerCreatedAt: 0 };
    const two = names.filter((n) => n.name === "acme/two");
    expect(decideAll({ names: two, known }, [read], GITHUB_RULES)[0]).toMatchObject({
      flags: [],
      confirmedSince: 20_000,
    });
  });
});
