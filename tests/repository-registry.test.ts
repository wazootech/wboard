import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { storableRepoRefProblem } from "@/core/scm/check.ts";
import { GITHUB } from "@/core/scm/github.ts";
import type { ProviderRef, RepoRef } from "@/core/scm/types.ts";
import { knownDirectory } from "@/github/directory.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import { handleRepositories } from "@/worker/repository-route.ts";
import type { Sighting } from "@/worker/repository-shapes.ts";
import { routeToOrg } from "@/worker/route.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const noLog = () => {
  throw new Error("no log");
};
const GITLAB: ProviderRef = { kind: "gitlab", instance: "gitlab.com" };

/** storageOf is a Durable Object's storage over `sql`, with nothing in its key-value part. */
const storageOf = (sql: ReturnType<typeof memorySql>) => ({
  sql,
  transactionSync: sql.transactionSync,
  kv: { get: () => undefined, put: () => {}, delete: () => false, list: () => [] },
});

function world() {
  const clock = { at: 10 };
  const sql = memorySql();
  const registry = new RepositoryRegistry(sql, () => clock.at);
  let runs = 0;
  /** sighting is one Start's answer, read at the current time, for a new run each time. */
  const sighting = (id: string, name: string, more: Partial<Sighting> = {}): Sighting => ({
    provider: GITHUB,
    id,
    name,
    askedName: name,
    runId: `ws_${++runs}`,
    readAt: clock.at,
    providerCreatedAt: null,
    ...more,
  });
  const see = (id: string, name: string, at: number, provider = GITHUB) => {
    clock.at = at;
    return registry.record(sighting(id, name, { provider }));
  };
  /** holder is the repository ID that held a name at a time. */
  const holder = (name: string, at: number) => registry.byName(GITHUB, name, at)?.id;
  const periods = (ref: RepoRef) => registry.byId(ref.repo)!.names.map((n) => [n.name, n.firstSeen, n.lastSeen]);
  return { sql, registry, see, sighting, holder, periods, clock };
}

describe("the repository registry (#250)", () => {
  test("a repeat sighting keeps the ID and extends the period", () => {
    const w = world();
    const first = w.see("7", "acme/app", 10);
    expect(w.see("7", "acme/app", 20)).toEqual(first);
    expect(first.repo).toMatch(/^repo_[0-9a-f-]{36}$/);
    expect(w.periods(first)).toEqual([["acme/app", 10, 20]]);
    expect(w.registry.byBinding(first.binding)).toEqual(w.registry.byId(first.repo)!);
    expect(w.registry.byId(first.repo)).toMatchObject({ createdAt: 10, bindings: [{ ref: first.binding }] });
  });

  test("a rename and a transfer add names and remove none, and a rename back starts a new period", () => {
    const w = world();
    const ref = w.see("7", "acme/app", 10);
    w.see("7", "acme/web", 20);
    w.see("7", "other/web", 30);
    expect(w.see("7", "acme/app", 40)).toEqual(ref);
    expect(w.periods(ref)).toEqual([
      ["acme/app", 10, 10],
      ["acme/web", 20, 20],
      ["other/web", 30, 30],
      ["acme/app", 40, 40],
    ]);
    expect(w.holder("acme/app", 10)).toBe(ref.repo);
    expect(w.holder("acme/app", 25)).toBeUndefined();
  });

  test("a name taken over passes to the other repository from then, and the earlier period stays", () => {
    const w = world();
    const old = w.see("7", "acme/app", 10);
    w.see("7", "acme/app", 20);
    const taken = w.see("8", "acme/app", 30);
    expect(taken.repo).not.toBe(old.repo);
    expect([w.holder("acme/app", 20), w.holder("acme/app", 30)]).toEqual([old.repo, taken.repo]);
    expect(w.periods(old)).toEqual([["acme/app", 10, 20]]);
    // Two repositories in one millisecond cannot be told apart, and the old holder's return is a new period.
    expect(w.see("7", "acme/app", 30)).toEqual(old);
    expect(w.holder("acme/app", 30)).toBeUndefined();
    expect(w.periods(old)).toHaveLength(2);
  });

  test("a name never seen, or a time outside every period, resolves to nothing", () => {
    const w = world();
    w.see("7", "acme/app", 10);
    w.see("7", "acme/app", 20);
    expect([w.holder("acme/app", 9), w.holder("acme/app", 21), w.holder("acme/nope", 15)]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(w.registry.byName(GITLAB, "acme/app", 15)).toBeUndefined();
    expect(w.registry.byBinding({ provider: GITHUB, id: "9" })).toBeUndefined();
    expect(w.registry.byId("repo_00000000-0000-4000-8000-000000000000")).toBeUndefined();
  });

  test("names compare ignoring case, and the latest spelling is kept", () => {
    const w = world();
    const ref = w.see("7", "Acme/App", 10);
    w.see("7", "acme/app", 20);
    expect(w.periods(ref)).toEqual([["acme/app", 10, 20]]);
    expect(w.holder("ACME/APP", 15)).toBe(ref.repo);
  });

  test("the same numeric ID under another provider is another repository", () => {
    const w = world();
    const github = w.see("7", "acme/app", 10);
    const gitlab = w.see("7", "acme/app", 20, GITLAB);
    expect(gitlab.repo).not.toBe(github.repo);
    expect(w.holder("acme/app", 10)).toBe(github.repo);
    expect(w.periods(github)).toEqual([["acme/app", 10, 10]]);
  });

  test("two concurrent records mint one ID", async () => {
    const w = world();
    const post = () => {
      const body = JSON.stringify(w.sighting("7", "acme/app"));
      return handleRepositories(
        new Request("https://presence.internal/x", { method: "POST", body }),
        storageOf(w.sql),
        noLog,
      );
    };
    const [a, b] = (await Promise.all((await Promise.all([post(), post()])).map((r) => r.json()))) as RepoRef[];
    expect(a).toEqual(b!);
    expect(w.sql.exec("SELECT id FROM repositories").toArray()).toHaveLength(1);
  });

  test("a restarted object finds the same repository, and only new tables were added", () => {
    const w = world();
    const ref = w.see("7", "acme/app", 10);
    const tables = () => w.sql.exec("SELECT name, sql FROM sqlite_master ORDER BY name").toArray();
    const made = tables();
    const again = new RepositoryRegistry(memorySql(w.sql.db as Database), () => 20);
    expect(again.record(w.sighting("7", "acme/app"))).toEqual(ref);
    expect(tables()).toEqual(made);
    expect(made.map((t) => t.name).filter((n) => !String(n).includes("delegations"))).toEqual(
      expect.arrayContaining(["repositories", "repository_bindings", "repository_names", "repository_runs"]),
    );
  });

  test("a name as a binding ID is not storable", async () => {
    const w = world();
    const named = (await knownDirectory().resolve("acme/app"))!;
    expect(storableRepoRefProblem(named)).toContain("name as its binding ID");
    expect(storableRepoRefProblem(w.see("7", "acme/app", 10))).toBeUndefined();
    expect(storableRepoRefProblem({ repo: named.repo, binding: { provider: GITLAB, id: "a/b" } })).toContain("name");
    expect(storableRepoRefProblem({ repo: named.repo, binding: { provider: GITLAB, id: "a%2Fb" } })).toContain("name");
    expect(() => w.see("acme", "acme/app", 10)).toThrow("name as its binding ID");
    expect(() => w.see("acme/app", "acme/app", 10, GITLAB)).toThrow("name as its binding ID");
    expect(() => w.see("8", "no-owner", 10)).toThrow("owner/repo");
  });

  test("a run keeps its repository and the name its Start asked for, apart from the sighted names", () => {
    const w = world();
    const sent = w.sighting("7", "acme/web", { askedName: "acme/app", runId: "ws_a" });
    const ref = w.registry.record(sent);
    expect(w.registry.byRun("ws_a")).toEqual({ repo: ref.repo, askedName: "acme/app", at: 10 });
    expect(w.registry.byRun("ws_b")).toBeUndefined();
    expect(w.periods(ref)).toEqual([["acme/web", 10, 10]]);
    w.clock.at = 20;
    expect(w.registry.record({ ...sent, name: "acme/new", askedName: "acme/other", readAt: 20 })).toEqual(ref);
    expect(w.registry.byRun("ws_a")).toEqual({ repo: ref.repo, askedName: "acme/app", at: 10 });
    expect(w.periods(ref)).toEqual([["acme/web", 10, 10]]);
    expect(() => w.registry.record({ ...sent, id: "8" })).toThrow("another repository");
    expect(w.registry.byBinding({ provider: GITHUB, id: "8" })).toBeUndefined();
  });

  test("the sighting and the run are written together or not at all", () => {
    const w = world();
    w.sql.exec("CREATE TRIGGER full BEFORE INSERT ON repository_runs BEGIN SELECT RAISE(ABORT, 'full'); END");
    expect(() => w.see("7", "acme/app", 10)).toThrow("full");
    expect(w.sql.exec("SELECT id FROM repositories").toArray()).toEqual([]);
    expect(w.sql.exec("SELECT seq FROM repository_names").toArray()).toEqual([]);
  });

  test("an answer read before a takeover but stored after it does not give the old holder the name", () => {
    const w = world();
    const old = w.see("7", "acme/app", 10);
    const taken = w.see("8", "acme/app", 30);
    w.clock.at = 40;
    expect(w.registry.record(w.sighting("7", "acme/app", { readAt: 20, runId: "ws_late" }))).toEqual(old);
    expect(w.registry.byRun("ws_late")?.repo).toBe(old.repo);
    expect(w.periods(old)).toEqual([["acme/app", 10, 10]]);
    expect([w.holder("acme/app", 30), w.holder("acme/app", 20)]).toEqual([taken.repo, undefined]);
  });

  test("a read time ahead of the object's clock counts as now, so later sightings are not skipped", () => {
    const w = world();
    const ref = w.registry.record(w.sighting("7", "acme/app", { readAt: 1_000 }));
    expect(w.periods(ref)).toEqual([["acme/app", 10, 10]]);
    w.see("7", "acme/app", 20);
    expect(w.periods(ref)).toEqual([["acme/app", 10, 20]]);
  });

  test("the provider's creation time is kept once, and is null until one is given", () => {
    const w = world();
    const ref = w.see("7", "acme/app", 10);
    const made = () => w.registry.byId(ref.repo)!.providerCreatedAt;
    expect(made()).toBeNull();
    w.registry.record(w.sighting("7", "acme/app", { providerCreatedAt: "soon" as unknown as number }));
    expect(made()).toBeNull();
    w.registry.record(w.sighting("7", "acme/app", { providerCreatedAt: 5 }));
    w.registry.record(w.sighting("7", "acme/app", { providerCreatedAt: 6 }));
    w.registry.record(w.sighting("7", "acme/app"));
    expect(made()).toBe(5);
  });

  test("the same ID on another instance of a provider is another repository", () => {
    const w = world();
    const here = w.see("7", "acme/app", 10);
    const there = w.see("7", "acme/app", 10, { kind: "github", instance: "github.acme.dev" });
    expect(there.repo).not.toBe(here.repo);
  });

  test("a sighting without a run, an asked name or a read time is refused", () => {
    const w = world();
    const bad: Partial<Sighting>[] = [{ runId: "" }, { askedName: "app" }, { readAt: 1.5 }];
    for (const more of bad) expect(() => w.registry.record(w.sighting("7", "acme/app", more))).toThrow();
    expect(w.sql.exec("SELECT id FROM repositories").toArray()).toEqual([]);
  });

  test("no public path reaches the registry", async () => {
    let forwarded = 0;
    const request = new Request("https://board.test/acme/internal/repositories", { method: "POST" });
    const response = await routeToOrg(request, new Set(["acme"]), async () => (forwarded++, new Response()));
    expect([response.status, forwarded]).toEqual([404, 0]);
    const read = new Request("https://presence.internal/internal/repositories", { method: "PUT" });
    expect((await handleRepositories(read, storageOf(world().sql), noLog)).status).toBe(405);
  });
});
