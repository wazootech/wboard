import { describe, expect, test } from "bun:test";
import { belongs } from "@/core/scm/belongs.ts";
import { GITHUB, renamed } from "@/core/scm/github.ts";
import type { RepoId } from "@/core/scm/types.ts";
import { idsOfItem } from "@/worker/item-rows.ts";
import { createLinkTables } from "@/worker/link-tables.ts";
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
    expect(belongs(meant(one), meant(two, true))).toBe(false);
    expect(belongs(meant(one), meant(two))).toBe(true);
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
    expect(on(15)).toMatchObject({ repo: repo("1"), proven: true });
    expect(on(30)).toMatchObject({ repo: "none" });
    expect(on(50)).toMatchObject({ repo: repo("2") });
    expect(on(50).proven).toBeUndefined();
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

/** history is a random registry over three repositories and names, with runs that have rows and runs that do not. */
function history(seed: number) {
  let state = seed;
  const pick = (n: number) => (state = (state * 48271) % 2147483647) % n;
  const sql = memorySql();
  createRunTables(sql);
  createLinkTables(sql);
  const see = seer(sql);
  const tasks: string[] = [];
  for (let i = 0; i < 12; i++) {
    const [repo, name] = [String(1 + pick(3)), NAMES[pick(3)] as string];
    if (pick(2) === 0) see(repo, name);
    else {
      const task = `${name}#${1 + pick(2)}`;
      saveRun(sql, session({ id: `ws_${i}`, task, intentKey: `i${i}`, startedAt: 100 + i }), true);
      tasks.push(task);
      if (pick(3) > 0) see(repo, NAMES[pick(3)] as string, `ws_${i}`);
    }
  }
  return { sql, tasks };
}

test("whatever the exact name finds, a lookup finds too, over random registry histories (#250)", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const { sql, tasks } = history(seed);
    for (const task of tasks) {
      const rows = sql.exec("SELECT id FROM sessions WHERE task = ?", task).toArray() as { id: string }[];
      for (const meaning of [{}, { live: true }, { delegation: SEEDED }]) {
        const found = idsOfItem(sql, "sessions", task, meaning);
        const missing = rows.map((r) => r.id).filter((id) => !found.includes(id));
        expect({ seed, task, missing }).toEqual({ seed, task, missing: [] });
      }
    }
  }
}, 60_000);
