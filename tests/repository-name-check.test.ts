import { describe, expect, test } from "bun:test";
import { recordItemProblem } from "@/core/scm/record-ref.ts";
import { GITHUB, GITHUB_RULES } from "@/core/scm/github.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import { authoredPathsHash, contentHashOf } from "@/core/seal/hash.ts";
import type { CheckpointSeal, SealScope } from "@/core/seal/types.ts";
import { saveDelegation } from "@/worker/delegation-rows.ts";
import { EventLog } from "@/worker/event-log.ts";
import { namesProblem } from "@/worker/repository-name-check.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import { keepRunRepository } from "@/worker/repository-runs.ts";
import { saveRun } from "@/worker/run-tables.ts";
import { SealEvents } from "@/worker/seal-events.ts";
import { SealStore } from "@/worker/seal-store.ts";
import { signedDelegation } from "./fixtures/delegation-fixture.ts";
import { ITEM } from "./fixtures/golden-records.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { session } from "./fixtures/run-world.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";

/** A registry where repository 1 was `acme/app`, then `acme/web`, and repository 2 took `acme/app` after it. */
function registry() {
  const sql = memorySql();
  const repos = new RepositoryRegistry(sql, () => 100);
  const seen = (id: string, name: string, runId: string, readAt: number, askedName = name) =>
    repos.record({
      provider: GITHUB,
      id,
      name,
      askedName,
      runId,
      readAt,
      providerCreatedAt: 1,
    });
  const first = seen("1", "acme/app", "ws_a", 10);
  seen("1", "acme/Web", "ws_b", 20, "acme/older");
  const second = seen("2", "acme/app", "ws_c", 30);
  const problem = (ref: RepoRef, name: string) => namesProblem(sql, [{ ref, name }]);
  return { sql, first, second, problem };
}

describe("namesProblem", () => {
  test("takes any name ever recorded for the repository, so a rename refuses nothing", () => {
    const { first, problem } = registry();
    for (const name of ["acme/app#7", "ACME/app", "acme/web#7", "acme/older#7"])
      expect(problem(first, name)).toBeUndefined();
  });

  test("refuses another repository's name, binding, instance or provider", () => {
    const { first, second, problem } = registry();
    expect(problem(second, "acme/web#7")).toContain("never recorded");
    expect(problem(first, "acme/nothing#7")).toContain("never recorded");
    expect(problem(first, "nonsense")).toContain("never recorded");
    const other = { ...first, binding: second.binding };
    expect(problem(other, "acme/app")).toContain("no such repository and binding");
    const elsewhere = {
      ...first,
      binding: {
        ...first.binding,
        provider: { kind: "github", instance: "ghe.io" },
      },
    };
    expect(problem(elsewhere, "acme/app")).toContain("no such repository and binding");
    const unknown = {
      ...first,
      binding: {
        ...first.binding,
        provider: { kind: "gitlab", instance: "gitlab.com" },
      },
    };
    expect(problem(unknown, "acme/app")).toBe("wboard has no rule for how gitlab names a repository");
  });

  test("a name seen or asked for on one instance does not pass on another", () => {
    const { sql, first, problem } = registry();
    const binding = {
      provider: { kind: "github", instance: "ghe.io" },
      id: "5",
    };
    sql.exec("INSERT INTO repository_bindings VALUES ('github', 'ghe.io', '5', ?, 1)", first.repo);
    const there = { ...first, binding };
    expect(problem(there, "acme/app")).toContain("never recorded");
    expect(problem(there, "acme/older")).toContain("never recorded");
    expect(problem(first, "acme/app")).toBeUndefined();
    expect(problem(first, "acme/older")).toContain("never recorded");
    sql.exec(
      "INSERT INTO repository_names VALUES (99, 'github', 'ghe.io', 'corp/app', 'corp/app', ?, 1, 1)",
      first.repo,
    );
    expect(problem(there, "corp/app")).toBeUndefined();
    expect(problem(first, "corp/app")).toContain("never recorded");
  });

  test("refuses one name standing for two repositories in one record", () => {
    const { sql, first, second } = registry();
    const item = { ref: first, name: "acme/app#7" };
    expect(namesProblem(sql, [item, { ref: second, name: "acme/app#9" }])).toContain("two repositories");
    expect(namesProblem(sql, [item, { ref: first, name: "acme/app#9" }])).toBeUndefined();
    expect(namesProblem(sql, [item, { ref: second, name: "acme/nothing" }])).toContain("never recorded");
  });
});

describe("a record's work item kind and number", () => {
  test("GitHub numbers issues and pull requests together, so a record's work item is an issue", () => {
    expect(recordItemProblem(ITEM, "acme/app#7")).toBeUndefined();
    expect(recordItemProblem({ ...ITEM, kind: "change" }, "acme/app#7")).toBe(
      "a record's GitHub work item is of kind issue",
    );
  });

  test("a provider with no rule for the kind is refused", () => {
    // Every provider with an item rule has a kind rule today, so GitHub's is taken away for one read.
    const { itemKind } = GITHUB_RULES;
    delete GITHUB_RULES.itemKind;
    try {
      expect(recordItemProblem(ITEM, "acme/app#7")).toContain("no rule for the kind");
    } finally {
      GITHUB_RULES.itemKind = itemKind;
    }
  });

  test("a number that only ends like the ID is another item", () => {
    expect(recordItemProblem(ITEM, "acme/app#17")).toContain("another item");
  });

  test("the effective terms of a delegation are checked like the granted ones", () => {
    const held = signedDelegation("s", "acme", "dlg_1", "acme/app#7", 0);
    const bad = {
      ...held,
      effective: { ...held.granted, workItemRef: { ...ITEM, id: "8" } },
    };
    expect(() => saveDelegation(memorySql(), bad, true)).toThrow("another item");
  });
});

describe("a recapture's repository reference", () => {
  const app = (ref?: RepoRef, name = "acme/app"): SealScope =>
    scope({
      repository: name,
      authoredPathsHash: authoredPathsHash(["a.ts"]),
      ...(ref && { repositoryRef: ref }),
    });
  let n = 0;
  const make = (one: SealScope): CheckpointSeal => {
    const made = seal({
      id: `seal_${++n}`,
      org: "acme",
      delegationId: "dlg_seeded",
      scopes: [one],
      capturedAt: n,
    });
    return { ...made, contentHash: contentHashOf(made) };
  };
  /** world seals run_1 once, with or without a repository row. */
  const world = (first: SealScope, row?: "first" | "second") => {
    const made = registry();
    const store = new SealStore(made.sql, new SealEvents(new EventLog(made.sql, () => "acme")), () => 0);
    const run = session({ id: "run_1", delegation: "dlg_seeded", state: "completed", endedAt: 1 });
    saveRun(made.sql, run, true);
    const keep = (which: "first" | "second") =>
      keepRunRepository(made.sql, "run_1", { repo: made[which].repo, askedName: "acme/app", at: 1 });
    if (row) keep(row);
    const sealed = store.capture(make(first)).scopes[0]!.repositoryRef;
    const again = (one: SealScope) => store.capture(make(one), true).scopes[0]!.repositoryRef;
    return { ...made, sealed, again, keep };
  };

  test("is the run's row's on a first seal, never the scope's own", () => {
    const w = world(app(), "first");
    expect(w.sealed).toEqual(w.first);
    expect(world(app(w.second), "first").sealed).toMatchObject({ binding: w.first.binding });
    expect(world(app(w.first)).sealed).toBeUndefined();
  });

  test("a later seal keeps the replaced one's, and refuses a scope of another repository", () => {
    const w = world(app(), "first");
    expect(w.again(app())).toEqual(w.first);
    expect(w.again(app(w.first))).toEqual(w.first);
    expect(() => w.again(app(w.second))).toThrow("is not the replaced seal's");
  });

  test("a later seal adds none, though the run has a row by then", () => {
    const w = world(app());
    w.keep("first");
    expect(w.again(app())).toBeUndefined();
    expect(w.again(app(w.second))).toBeUndefined();
  });

  test("none is written for a name the registry never recorded", () => {
    expect(world(app(undefined, "acme/nothing"), "first").sealed).toBeUndefined();
  });
});
