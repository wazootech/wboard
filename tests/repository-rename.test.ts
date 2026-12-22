import { signatureOf } from "@/core/delegation/sign.ts";
import type { DelegationId } from "@/core/delegation/types.ts";
import { describe, expect, test } from "bun:test";
import { belongs } from "@/core/scm/belongs.ts";
import { GITHUB } from "@/core/scm/github.ts";
import type { ProviderRef } from "@/core/scm/types.ts";
import { idsOfItem } from "@/worker/item-rows.ts";
import { createLinkTables, LINKS_TABLE } from "@/worker/link-tables.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import { resolveRecord, resolveRepository } from "@/worker/repository-resolve.ts";
import { createRunTables, saveRun } from "@/worker/run-tables.ts";
import { FORGE } from "./fixtures/fake-provider.ts";
import { memorySql, SEEDED } from "./fixtures/memory-sql.ts";
import { session } from "./fixtures/run-world.ts";
import { APP, WEB, onForge, seer, stored, world } from "./fixtures/rename-world.ts";

describe("a renamed repository's work item on Start (#250)", () => {
  test("a live run under the earlier name stops a second writer", () => {
    const w = world();
    const first = w.run(APP, "1");
    w.see("1", "acme/web");
    expect(w.start(WEB)).toMatchObject({ kind: "conflict", holder: { id: first.id } });
    expect(w.store.live()).toHaveLength(1);
  });

  test("an open delegation under an earlier name is ended by name, never on a guess", () => {
    const w = world();
    const first = w.run(APP, "1");
    w.store.endForTask(APP, "release");
    w.see("1", "acme/web");
    const id = first.delegation!;
    for (const asked of [w.start(WEB), w.start(WEB, { preview: true }), w.start(WEB, { supersedes: id })]) {
      expect(asked).toMatchObject({ kind: "refused" });
      expect(asked.kind === "refused" && asked.reason).toContain(`${id} was granted as ${APP}, which may be`);
    }
    expect(w.delegations.get(id)?.status).toBe("granted");
    w.delegations.retract(id, w.delegations.get(id)!.delegator, "renamed");
    expect(w.start(WEB).kind).toBe("new");
  });

  test("superseding ends the named one and those of its very name, and refuses while another is open", () => {
    const w = world();
    const api = "acme/api#7";
    const one = w.run(api, "1").delegation!;
    w.store.endForTask(api, "release");
    const two = w.run(APP, "2").delegation!;
    w.store.endForTask(APP, "release");
    w.see("1", "acme/app");
    for (const over of [{ supersedes: two }, { supersedes: two, preview: true }]) {
      const asked = w.start(APP, over);
      expect(asked.kind === "refused" && asked.reason).toContain(`${one}, granted as ${api}, is also open`);
    }
    expect([one, two].map((id) => w.delegations.get(id)?.status)).toEqual(["granted", "granted"]);
    // The store holds the same rule, whoever grants: it ends neither the other one nor a named one under another name.
    const grant = (supersedes: DelegationId) => () => {
      const old = w.delegations.get(two)!;
      const next = { org: old.org, id: "dlg_next" as DelegationId, delegator: old.delegator, termsHash: old.termsHash };
      const signature = signatureOf(w.grants.key!, next);
      w.delegations.grant({ ...old, ...next, signature, intentKey: "next", supersedes }, old.delegator);
    };
    expect(grant(two as DelegationId)).toThrow(`already has an open delegation (${one}, granted as ${api})`);
    expect(grant(one as DelegationId)).toThrow("may be an earlier name");
    expect([one, two].map((id) => w.delegations.get(id)?.status)).toEqual(["granted", "granted"]);
    w.delegations.retract(one, w.delegations.get(one)!.delegator, "not this work");
    const ends = [{ delegation: two, workItem: APP }];
    expect(w.start(APP, { supersedes: two, preview: true })).toMatchObject({ kind: "terms", ends });
    expect(w.start(APP, { supersedes: two }).kind).toBe("new");
    expect(w.delegations.get(two)?.status).toBe("superseded");
  });

  test("a new name holder is only a guess: the old run still blocks the name, as before", () => {
    const w = world();
    const first = w.run(APP, "1");
    w.see("1", "acme/web");
    w.see("2", "acme/app");
    expect(w.start(APP)).toMatchObject({ kind: "conflict", holder: { id: first.id } });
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
    expect(w.start(APP).kind).toBe("conflict");
    expect(idsOfItem(w.sql, "sessions", APP)).toEqual([one.id, two.id]);
  });
});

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
    // The new holder is a guess, so the exact name still counts; the delegation's runs add the renamed one.
    expect(s.of(APP)).toEqual(["ws_old"]);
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
