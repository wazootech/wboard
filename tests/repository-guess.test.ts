import { afterEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { belongs } from "@/core/scm/belongs.ts";
import { GITHUB, renamed } from "@/core/scm/github.ts";
import type { RepoId } from "@/core/scm/types.ts";
import { idsOfItem } from "@/worker/item-rows.ts";
import { createLinkTables, LINKS_TABLE } from "@/worker/link-tables.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import { meantBy, resolveRepository } from "@/worker/repository-resolve.ts";
import { reserveStart } from "@/worker/reserve.ts";
import { createRunTables, saveRun } from "@/worker/run-tables.ts";
import { RunStore } from "@/worker/runs.ts";
import { memorySql, SEEDED } from "./fixtures/memory-sql.ts";
import { APP, onForge, seer, stored, WEB, world } from "./fixtures/rename-world.ts";
import { session } from "./fixtures/run-world.ts";

describe("only proof sets a record aside (#250)", () => {
  const meant = (repo: RepoId, proven?: boolean) => ({
    label: { provider: GITHUB, name: "acme/app", at: 1 },
    repo,
    proven,
  });
  const one = "repo_1f1f1f1f-1111-4222-8333-444444444444";
  const two = "repo_2f2f2f2f-1111-4222-8333-444444444444";

  test("a Start's own read proves another repository: the old run and delegation are not its", () => {
    const w = world();
    const first = w.run(APP, "1");
    w.see("1", "acme/web");
    const other = w.see("2", "acme/app");
    const started = w.start(APP, { repo: other });
    expect(started.kind).toBe("new");
    expect(started.kind === "new" && String(started.session.delegation)).not.toBe(first.delegation);
  });

  test("a sighting that covers the time does, a guess does not", () => {
    expect(belongs(meant(one, true), meant(two, true))).toBe(false);
    // One side's proof is not enough: a link's record stays.
    expect(belongs(meant(one), meant(two, true))).toBe(true);
    expect(belongs(meant(one), meant(two))).toBe(true);
  });

  test("with the read's proof, a delegation under the earlier name is superseded, and the preview lists it", () => {
    const w = world();
    const id = w.run(APP, "1").delegation!;
    w.store.endForTask(APP, "release");
    const repo = w.see("1", "acme/web");
    const asked = w.start(WEB, { repo });
    expect(asked).toMatchObject({ kind: "changed", changed: ["repository"] });
    expect(asked.kind === "changed" && asked.reason).toContain("an earlier name");
    const ends = [{ delegation: String(id), workItem: APP }];
    expect(w.start(WEB, { repo, supersedes: id, preview: true })).toMatchObject({ kind: "terms", ends });
    expect(w.start(WEB, { repo, supersedes: id }).kind).toBe("new");
    expect(w.delegations.get(id)?.status).toBe("superseded");
  });

  test("a run that continues a delegation is recorded with the repository the Start read", () => {
    const w = world();
    w.run(APP, "1");
    w.store.endForTask(APP, "release");
    const repo = w.see("1", "acme/app");
    const next = w.start(APP, { repo });
    if (next.kind !== "new") throw new Error(next.kind);
    const rows = w.sql.exec("SELECT repo_id FROM repository_runs WHERE run_id = ?", next.session.id).toArray();
    expect(rows).toEqual([{ repo_id: repo }]);
  });

  test("a link covers a delegation by the time it was drafted, as the report dates it", () => {
    const s = stored();
    const repo = s.see("1", "acme/app");
    s.see("1", "acme/web");
    s.sql.exec(
      `INSERT INTO delegations (id, work_item, status, delegator, expires_at, granted_at, detail)
       VALUES ('dlg_old', ?, 'granted', 'ada', 0, 10000, '{"draftedAt":100}')`,
      APP,
    );
    s.link(repo, { rows: 5 });
    expect(idsOfItem(s.sql, "delegations", WEB)).toEqual(["dlg_old"]);
  });

  test("the last holder is a guess after its sighting, and nothing is said before or between", () => {
    const sql = memorySql();
    let at = 0;
    const registry = new RepositoryRegistry(sql, () => at);
    for (const [id, when] of [
      ["1", 10],
      ["1", 20],
      ["2", 40],
    ] as const) {
      at = when;
      const run = { runId: `ws_${when}`, askedName: "acme/app" };
      registry.record({ provider: GITHUB, id, name: "acme/app", providerCreatedAt: 1, readAt: when, ...run });
    }
    const repo = (id: string) => registry.byBinding({ provider: GITHUB, id })!.id;
    const on = (when: number) => meantBy(sql, { provider: GITHUB, name: "acme/app", at: when });
    expect(on(5)).toMatchObject({ repo: "none" });
    expect(on(15)).toMatchObject({ repo: repo("1") });
    expect(on(30)).toMatchObject({ repo: "none" });
    expect(on(50)).toMatchObject({ repo: repo("2") });
    expect([15, 50].map((when) => on(when).proven)).toEqual([undefined, undefined]);
  });

  test("a sighting at a second provider does not hide a rename at the first", () => {
    const s = stored();
    const repo = s.see("1", "acme/app");
    s.see("1", "acme/web");
    onForge(s.sql, repo, "team/thing");
    expect(resolveRepository(s.sql, { provider: GITHUB, name: "acme/app", at: 1000 })).toBe("none");
    expect(resolveRepository(s.sql, { provider: GITHUB, name: "acme/web", at: 1000 })).toBe(repo);
  });

  test("two instances of one kind are two places", () => {
    const here = { provider: GITHUB, name: "acme/app", at: 1 };
    const there = { ...here, provider: { ...GITHUB, instance: "ghe.example.com" } };
    expect(belongs({ label: here, repo: "none" }, { label: there, repo: "none" })).toBe(false);
  });

  test("a reservation asks its delegation which repository is meant", () => {
    const sql = memorySql();
    createRunTables(sql);
    const see = seer(sql);
    const store = new RunStore(sql, () => 1000);
    saveRun(sql, session({ id: "ws_live", task: WEB, intentKey: "i1", startedAt: 100, state: "running" }), true);
    see("1", "acme/app", "ws_live");
    see("1", "acme/web");
    see("2", "acme/app");
    const wanted = session({ id: "ws_fix", intentKey: "i2" });
    expect(reserveStart(store, wanted)).toMatchObject({ kind: "conflict", holder: { id: "ws_live" } });
  });

  test("an open delegation under the very name asked for is continued first", () => {
    const w = world();
    const first = w.run(APP, "1");
    w.store.endForTask(APP, "release");
    // Before the registry knew the two names were one, a second delegation was granted under the new one.
    const second = w.run(WEB, "2");
    w.store.endForTask(WEB, "release");
    w.sql.exec(
      "UPDATE repository_runs SET repo_id = (SELECT repo_id FROM repository_runs WHERE run_id = ?) WHERE run_id = ?",
      first.id,
      second.id,
    );
    w.see("1", "acme/app");
    w.see("1", "acme/web");
    expect(w.delegations.forTask(WEB).map((d) => String(d.id))).toEqual([first.delegation!, second.delegation!]);
    expect(w.start(WEB, { preview: true })).toMatchObject({
      continues: { delegation: second.delegation, writeRuns: 1 },
    });
    expect(w.start(APP, { preview: true })).toMatchObject({
      continues: { delegation: first.delegation, writeRuns: 1 },
    });
  });

  test("a preview during a run under an earlier name says so, and spelling is not a rename", () => {
    const w = world();
    w.run(APP, "1");
    w.see("1", "acme/web");
    expect(() => w.start(WEB, { preview: true })).toThrow("earlier name");
    expect(renamed("Acme/App#7", APP)).toBe(false);
    expect(renamed(APP, WEB)).toBe(true);
  });
});

const NAMES = ["acme/app", "acme/web", "acme/api"];
// One clock for the histories, the resolver and the counts, so a slow computer reads them as a fast one does.
const NOW = 1_800_000_000_000;
afterEach(() => void setSystemTime());

/** history is a random registry over three repositories and names, its clock ahead of or behind the resolver's. */
function history(seed: number) {
  setSystemTime(NOW);
  // Repository IDs that follow from the seed: a link picks among them in their stored order.
  let minted = 0;
  const uuid = () => `00000000-0000-4000-8000-${String(seed * 1000 + ++minted).padStart(12, "0")}` as const;
  const ids = spyOn(crypto, "randomUUID").mockImplementation(uuid);
  let state = seed;
  const pick = (n: number) => (state = (state * 48271) % 2147483647) % n;
  const sql = memorySql();
  createRunTables(sql);
  createLinkTables(sql);
  let at = 0;
  const registry = new RepositoryRegistry(sql, () => at);
  const see = (id: string, name: string, runId: string) => {
    at = NOW + ([-60_000, 0, 60_000][pick(3)] as number);
    const sighting = { provider: GITHUB, id, name, providerCreatedAt: 1, readAt: at, runId, askedName: name };
    registry.record(sighting);
  };
  const tasks: string[] = [];
  const link = (name: string) => {
    const ids = sql.exec("SELECT id FROM repositories").toArray() as { id: string }[];
    if (ids.length === 0) return;
    sql.exec(
      `INSERT INTO ${LINKS_TABLE} (kind, instance, name, repo_id, provider_id, repo_name, from_at, to_at, rows, flags,
       approved_by, approved_login, approved_at, digest)
       VALUES ('github', 'github.com', ?, ?, '1', ?, 0, 9000, '{"sessions":99}', '[]', 42, 'ada', 1, 'd')`,
      name,
      ids[pick(ids.length)]!.id,
      name,
    );
  };
  for (let i = 0; i < 12; i++) {
    const [repo, name] = [String(1 + pick(3)), NAMES[pick(3)] as string];
    if (pick(2) === 0) see(repo, name, `ws_seen_${i}`);
    else {
      const task = `${name}#${1 + pick(2)}`;
      const run = session({ id: `ws_${i}`, task, intentKey: `i${i}`, startedAt: 100 + i, state: "running" });
      saveRun(sql, run, true);
      tasks.push(task);
      if (pick(3) > 0) see(repo, NAMES[pick(3)] as string, `ws_${i}`);
      if (pick(3) === 0) link(name);
    }
  }
  ids.mockRestore();
  return { sql, tasks };
}

test("with no fresh read, whatever the exact name blocks is blocked, over random registry histories (#250)", () => {
  let covered = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const { sql, tasks } = history(seed);
    const store = new RunStore(sql, () => 1000);
    for (const task of tasks) {
      const rows = sql.exec("SELECT id FROM sessions WHERE task = ?", task).toArray() as { id: string }[];
      const name = task.split("#")[0] as string;
      const sighting = "SELECT 1 FROM repository_names WHERE name = ? AND first_seen <= ? AND last_seen >= ?";
      covered += sql.exec(sighting, name, NOW, NOW).toArray().length > 0 ? 1 : 0;
      expect(reserveStart(store, session({ id: "ws_new", task, intentKey: "new" })).kind).toBe("conflict");
      for (const meaning of [{}, { live: true }, { delegation: SEEDED }]) {
        const found = idsOfItem(sql, "sessions", task, meaning);
        const missing = rows.map((r) => r.id).filter((id) => !found.includes(id));
        expect({ seed, task, missing }).toEqual({ seed, task, missing: [] });
      }
    }
  }
  // The histories reach names that a sighting covers now, the path that once counted as proof.
  expect(covered).toBeGreaterThan(20);
}, 60_000);

test("with a fresh read, only a run's own row sets it aside, whatever the links say (#250)", () => {
  let linked = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const { sql, tasks } = history(seed);
    const store = new RunStore(sql, () => 1000);
    const repos = sql.exec("SELECT id FROM repositories").toArray() as { id: RepoId }[];
    for (const task of tasks) {
      const query =
        "SELECT s.id, r.repo_id FROM sessions s LEFT JOIN repository_runs r ON r.run_id = s.id WHERE task = ?";
      const exact = sql.exec(query, task).toArray() as { id: string; repo_id: RepoId | null }[];
      const name = task.split("#")[0] as string;
      const links = sql.exec(`SELECT repo_id FROM ${LINKS_TABLE} WHERE name = ?`, name).toArray() as {
        repo_id: string;
      }[];
      for (const { id: repo } of repos) {
        const must = exact.filter((run) => run.repo_id === null || run.repo_id === repo).map((run) => run.id);
        const found = idsOfItem(sql, "sessions", task, { repo });
        expect({ seed, task, missing: must.filter((id) => !found.includes(id)) }).toMatchObject({ missing: [] });
        if (must.length === 0) continue;
        const wanted = session({ id: "ws_new", task, intentKey: "new" });
        expect(reserveStart(store, wanted, undefined, repo).kind).toBe("conflict");
        const rowless = exact.some((run) => run.repo_id === null);
        linked += rowless && links.length > 0 && links.every((l) => l.repo_id !== repo) ? 1 : 0;
      }
    }
  }
  // The histories reach a run with no row under a name a link gives to another repository.
  expect(linked).toBeGreaterThan(5);
}, 60_000);
