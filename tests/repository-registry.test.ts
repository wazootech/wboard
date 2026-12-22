import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { storableRepoRefProblem } from "@/core/scm/check.ts";
import { GITHUB } from "@/core/scm/github.ts";
import type { ProviderRef, RepoRef } from "@/core/scm/types.ts";
import { fixedDirectory } from "@/github/directory.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import { handleRepositories } from "@/worker/repository-route.ts";
import { routeToOrg } from "@/worker/route.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const GITLAB: ProviderRef = { kind: "gitlab", instance: "gitlab.com" };

function world() {
  const clock = { at: 10 };
  const sql = memorySql();
  const registry = new RepositoryRegistry(sql, () => clock.at);
  const see = (id: string, name: string, at: number, provider = GITHUB) => {
    clock.at = at;
    return registry.record({ provider, id, name });
  };
  /** holder is the repository ID that held a name at a time. */
  const holder = (name: string, at: number) => registry.byName(GITHUB, name, at)?.id;
  const periods = (ref: RepoRef) => registry.byId(ref.repo)!.names.map((n) => [n.name, n.firstSeen, n.lastSeen]);
  return { sql, registry, see, holder, periods, clock };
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
    // Even in the same millisecond the later sighting holds the name, and the old holder's return is a new period.
    expect(w.see("7", "acme/app", 30)).toEqual(old);
    expect(w.holder("acme/app", 30)).toBe(old.repo);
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
      const body = JSON.stringify({ provider: GITHUB, id: "7", name: "acme/app" });
      return handleRepositories(new Request("https://presence.internal/x", { method: "POST", body }), w.sql);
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
    expect(again.record({ provider: GITHUB, id: "7", name: "acme/app" })).toEqual(ref);
    expect(tables()).toEqual(made);
    expect(made.map((t) => t.name).filter((n) => !String(n).includes("delegations"))).toEqual(
      expect.arrayContaining(["repositories", "repository_bindings", "repository_names"]),
    );
  });

  test("a name as a binding ID is not storable", () => {
    const w = world();
    const named = fixedDirectory("acme/app").ref;
    expect(storableRepoRefProblem(named)).toContain("name as its binding ID");
    expect(storableRepoRefProblem(w.see("7", "acme/app", 10))).toBeUndefined();
    expect(storableRepoRefProblem({ repo: named.repo, binding: { provider: GITLAB, id: "a/b" } })).toContain("name");
    expect(() => w.see("acme", "acme/app", 10)).toThrow("name as its binding ID");
    expect(() => w.see("acme/app", "acme/app", 10, GITLAB)).toThrow("name as its binding ID");
    expect(() => w.see("8", "no-owner", 10)).toThrow("owner/repo");
  });

  test("no public path reaches the registry, and its route has no read", async () => {
    let forwarded = 0;
    const request = new Request("https://board.test/acme/internal/repositories", { method: "POST" });
    const response = await routeToOrg(request, new Set(["acme"]), async () => (forwarded++, new Response()));
    expect([response.status, forwarded]).toEqual([404, 0]);
    const read = new Request("https://presence.internal/internal/repositories");
    expect((await handleRepositories(read, world().sql)).status).toBe(405);
  });
});
