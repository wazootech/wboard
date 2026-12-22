import { describe, expect, test } from "bun:test";
import { newRecord } from "@/backend/records.ts";
import { belongs } from "@/core/scm/belongs.ts";
import { GITHUB } from "@/core/scm/github.ts";
import type { ProviderRef, RepoId } from "@/core/scm/types.ts";
import { idsOfItem } from "@/worker/item-rows.ts";
import { createLinkTables, LINKS_TABLE } from "@/worker/link-tables.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import { resolveRecord, resolveRepository } from "@/worker/repository-resolve.ts";
import { createRunTables, saveRun } from "@/worker/run-tables.ts";
import { startGrant, type StartGrantRequest } from "@/worker/start-grant.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { FORGE } from "./fixtures/fake-provider.ts";
import { memorySql, SEEDED } from "./fixtures/memory-sql.ts";
import { session } from "./fixtures/run-world.ts";
import { startWorld } from "./fixtures/start-world.ts";

const MODEL = "claude-sonnet-5-5";
const APP = "acme/app#7";
const WEB = "acme/web#7";

type Sql = ReturnType<typeof memorySql>;

/** seer records in the registry that repository `id` was seen under `name` when the run `runId` started. */
function seer(sql: Sql) {
  let at = 0;
  const registry = new RepositoryRegistry(sql, () => at);
  let runs = 0;
  return (id: string, name: string, runId = `ws_seen_${runs}`) => {
    at += 10 + runs++;
    const sighting = { provider: GITHUB, id, name, providerCreatedAt: 1, readAt: at, runId, askedName: name };
    return registry.record(sighting).repo;
  };
}

/** world is a Start world whose `start` asks for one work item in a new intent window each time. */
function world() {
  const w = startWorld();
  const see = seer(w.sql as Sql);
  const start = (task: string, over: Partial<StartGrantRequest> = {}) => {
    w.now.at += 120_000;
    const who = { userId: 42, login: "ada" };
    const run = newRecord({ pilot: who, task, model: MODEL, payer: "org" }, new FakeAdapter(), w.now.at);
    return startGrant(w.grants, { run, models: [MODEL], ...over });
  };
  const run = (task: string, repo: string) => {
    const result = start(task);
    if (result.kind !== "new") throw new Error(`expected a new run, got ${result.kind}`);
    see(repo, task.split("#")[0] as string, result.session.id);
    return result.session;
  };
  return { ...w, see, start, run };
}

describe("a renamed repository's work item on Start (#250)", () => {
  test("a live run under the earlier name stops a second writer", () => {
    const w = world();
    const first = w.run(APP, "1");
    w.see("1", "acme/web");
    expect(w.start(WEB)).toMatchObject({ kind: "conflict", holder: { id: first.id } });
    expect(w.store.live()).toHaveLength(1);
  });

  test("an open delegation under the earlier name is superseded by a person, not replaced silently", () => {
    const w = world();
    const first = w.run(APP, "1");
    w.store.endForTask(APP, "release");
    w.see("1", "acme/web");
    const asked = w.start(WEB);
    expect(asked).toMatchObject({ kind: "changed", changed: ["repository"] });
    expect(asked.kind === "changed" && asked.reason).toContain(APP);
    expect(w.delegations.forTask(WEB)).toHaveLength(1);
    expect(w.start(WEB, { supersedes: first.delegation! }).kind).toBe("new");
    expect(w.delegations.get(first.delegation!)?.status).toBe("superseded");
    expect(w.delegations.forTask(WEB).map((d) => d.granted.workItem)).toEqual([APP, WEB]);
  });

  test("a new repository under the old name inherits neither the run nor the delegation", () => {
    const w = world();
    const first = w.run(APP, "1");
    w.see("1", "acme/web");
    w.see("2", "acme/app");
    const other = w.start(APP);
    expect(other.kind).toBe("new");
    expect(other.kind === "new" && other.session.delegation).not.toBe(first.delegation);
    expect(w.delegations.forTask(APP)).toHaveLength(1);
    expect(w.start(WEB)).toMatchObject({ kind: "conflict", holder: { id: first.id } });
  });

  test("two repositories that swap names each keep their own", () => {
    const w = world();
    const one = w.run(APP, "1");
    const two = w.run(WEB, "2");
    w.see("1", "acme/spare");
    w.see("2", "acme/app");
    w.see("1", "acme/web");
    expect(w.start(WEB)).toMatchObject({ kind: "conflict", holder: { id: one.id } });
    expect(w.start(APP)).toMatchObject({ kind: "conflict", holder: { id: two.id } });
  });
});

/** stored is a run table with one run of `acme/app#7` under no registry row, and the registry knowing repository 1. */
function stored() {
  const sql = memorySql();
  createRunTables(sql);
  createLinkTables(sql);
  const see = seer(sql);
  saveRun(sql, session({ id: "ws_old", startedAt: 100 }), true);
  const link = (repo: string, over: { from?: number; to?: number; rows?: number } = {}) =>
    sql.exec(
      `INSERT INTO ${LINKS_TABLE} (kind, instance, name, repo_id, provider_id, repo_name, from_at, to_at, rows, flags,
       approved_by, approved_login, approved_at, digest) VALUES ('github', 'github.com', 'acme/app', ?, '1', 'acme/web', ?, ?, ?, '[]', 42, 'ada', 1, 'd')`,
      repo,
      over.from ?? 0,
      over.to ?? 200,
      JSON.stringify({ sessions: over.rows ?? 1 }),
    );
  return { sql, see, link, of: (task: string) => idsOfItem(sql, "sessions", task) };
}

describe("what finds an old record (#250)", () => {
  test("an approved link does, until it is withdrawn", () => {
    const s = stored();
    const repo = s.see("1", "acme/web");
    expect(s.of(WEB)).toEqual([]);
    s.link(repo);
    expect(s.of(WEB)).toEqual(["ws_old"]);
    s.sql.exec(`UPDATE ${LINKS_TABLE} SET withdrawn_at = 5`);
    expect(s.of(WEB)).toEqual([]);
  });

  test.each([{ to: 99 }, { from: 101 }, { rows: 0 }])("a link that does not cover it does not: %o", (over) => {
    const s = stored();
    s.link(s.see("1", "acme/web"), over);
    expect(s.of(WEB)).toEqual([]);
  });

  test("a link at another provider says nothing about our record", () => {
    const s = stored();
    s.link(s.see("1", "acme/web"));
    s.sql.exec(`UPDATE ${LINKS_TABLE} SET withdrawn_at = 5`);
    s.sql.exec(
      `INSERT INTO ${LINKS_TABLE} (kind, instance, name, repo_id, provider_id, repo_name, from_at, to_at, rows, flags,
       approved_by, approved_login, approved_at, digest) SELECT ?, ?, name, repo_id, provider_id, repo_name, from_at,
       to_at, rows, flags, approved_by, approved_login, approved_at, digest FROM ${LINKS_TABLE}`,
      FORGE.kind,
      FORGE.instance,
    );
    expect(s.of(WEB)).toEqual([]);
  });

  test("the run's own registry row wins over a link", () => {
    const s = stored();
    const linked = s.see("1", "acme/web");
    s.see("2", "acme/app", "ws_old");
    s.see("2", "acme/api");
    s.link(linked);
    expect(s.of(WEB)).toEqual([]);
    expect(s.of("acme/api#7")).toEqual(["ws_old"]);
  });

  test("a delegation's own runs say which repository is meant, and a name it left says nothing", () => {
    const s = stored();
    s.see("1", "acme/app", "ws_old");
    saveRun(s.sql, session({ id: "ws_new", task: WEB, intentKey: "i2", startedAt: 101 }), true);
    s.see("1", "acme/web", "ws_new");
    expect(s.of(APP)).toEqual(["ws_old"]);
    s.see("2", "acme/app");
    expect(s.of(APP)).toEqual([]);
    expect(idsOfItem(s.sql, "sessions", APP, { delegation: SEEDED })).toEqual(["ws_old", "ws_new"]);
  });

  test("a transfer to another org gives that org nothing: its own store holds no records", () => {
    const s = stored();
    s.see("1", "acme/app", "ws_old");
    s.see("1", "other/app");
    const other = memorySql();
    createRunTables(other);
    createLinkTables(other);
    seer(other)("1", "other/app");
    expect(idsOfItem(other, "sessions", "other/app#7")).toEqual([]);
    expect(idsOfItem(other, "sessions", APP)).toEqual([]);
  });

  test("with nothing in the registry, rows are those of the exact work item", () => {
    const sql = memorySql();
    createRunTables(sql);
    for (const [i, task] of [APP, WEB, APP, "other/app#7", "acme/app#8"].entries())
      saveRun(sql, session({ id: `ws_${i}`, task, intentKey: task + i, startedAt: 100 + i }), true);
    const exact = (task: string) =>
      sql
        .exec("SELECT id FROM sessions WHERE task = ? ORDER BY rowid", task)
        .toArray()
        .map((r) => r.id);
    const check = () => {
      for (const task of [APP, WEB, "other/app#7", "acme/app#8", "acme/none#1"])
        expect(idsOfItem(sql, "sessions", task)).toEqual(exact(task) as string[]);
    };
    check();
    new RepositoryRegistry(sql);
    createLinkTables(sql);
    check();
  });
});

const FORGE_NAME = "acme/web";

/** bind gives a repository a second binding, at the fake provider, and a name seen there. */
function onForge(sql: Sql, repo: RepoId, name: string) {
  sql.exec("INSERT INTO repository_bindings VALUES (?, ?, 'R-one', ?, 1)", FORGE.kind, FORGE.instance, repo);
  sql.exec(
    "INSERT INTO repository_names (kind, instance, name, name_key, repo_id, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, 1, 5)",
    FORGE.kind,
    FORGE.instance,
    name,
    name,
    repo,
  );
}

describe("a repository is wboard's, and a provider only binds it (#250)", () => {
  const label = (provider: ProviderRef, name = FORGE_NAME) => ({ provider, name, at: 1000 });

  test("records seen through either of two bindings are one repository's", () => {
    const s = stored();
    const repo = s.see("1", "acme/app", "ws_old");
    onForge(s.sql, repo, "team/thing");
    const github = { repo, binding: { provider: GITHUB, id: "1" } };
    const forge = { repo, binding: { provider: FORGE, id: "R-one" } };
    expect([github, forge, label(FORGE, "team/thing")].map((of) => resolveRepository(s.sql, of))).toEqual([
      repo,
      repo,
      repo,
    ]);
    const record = { label: label(GITHUB, "acme/app"), repo };
    expect(belongs(record, { label: label(FORGE, "team/thing"), repo })).toBe(true);
  });

  test("the same name at another provider or instance is another repository", () => {
    const s = stored();
    const other = "repo_1f1f1f1f-1111-4222-8333-444444444444";
    onForge(s.sql, other, FORGE_NAME);
    expect(resolveRepository(s.sql, label(FORGE))).toBe(other);
    expect(resolveRepository(s.sql, label(GITHUB))).toBe("none");
    expect(resolveRepository(s.sql, label({ kind: "forge", instance: "forge.example" }))).toBe("none");
    expect(belongs({ label: label(FORGE), repo: "none" }, { label: label(GITHUB), repo: "none" })).toBe(false);
    expect(resolveRecord([], [], label(GITHUB), { table: "sessions", row: 1 })).toBe("none");
  });

  test("a binding that leads elsewhere, and rows that disagree, are unclear", () => {
    const s = stored();
    const repo = s.see("1", "acme/app");
    const other = s.see("2", "acme/api");
    expect(resolveRepository(s.sql, { repo: other, binding: { provider: GITHUB, id: "1" } })).toBe("unclear");
    expect(resolveRecord([repo, other], [], label(GITHUB), { table: "sessions", row: 1 })).toBe("unclear");
  });
});
