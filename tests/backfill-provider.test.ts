import { describe, expect, test } from "bun:test";
import { whyOf } from "@/core/scm/backfill-refusal.ts";
import { decideAll } from "@/core/scm/backfill.ts";
import { GITHUB, GITHUB_RULES } from "@/core/scm/github.ts";
import { providerRules } from "@/core/scm/naming.ts";
import { bindingKey } from "@/core/scm/repository.ts";
import type { NamedRecords } from "@/core/scm/stored-names.ts";
import { readRepositoryId } from "@/github/repository-id.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import { readRegistry } from "@/worker/stored-registry.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

/** FAKE is a provider whose names are case-sensitive and whose times are exact. */
const FAKE = { kind: "fake", instance: "fake.test" };

function world() {
  const sql = memorySql();
  const registry = new RepositoryRegistry(sql, () => 100);
  let run = 0;
  const see = (provider: typeof FAKE, id: string, name: string) =>
    registry.record({
      provider,
      id,
      name,
      askedName: name,
      providerCreatedAt: null,
      readAt: 10,
      runId: `ws_${++run}`,
    }).repo;
  return { sql, registry, see };
}

describe("what a provider decides (#251)", () => {
  test("GitHub ignores case in names, as stored before; a case-sensitive provider keeps two apart", async () => {
    const w = world();
    const hub = w.see(GITHUB, "7", "Acme/App");
    const [upper, lower] = [w.see(FAKE, "a", "Acme/App"), w.see(FAKE, "b", "acme/app")];
    expect(upper).not.toBe(lower);
    expect(w.registry.byName(GITHUB, "ACME/APP", 10)?.id).toBe(hub);
    expect(w.registry.byName(FAKE, "Acme/App", 10)?.id).toBe(upper);
    expect(w.registry.byName(FAKE, "acme/app", 10)?.id).toBe(lower);
    expect(w.registry.byName(FAKE, "ACME/APP", 10)).toBeUndefined();
    const keys = w.sql.exec("SELECT kind, name_key FROM repository_names ORDER BY seq").toArray();
    expect(keys).toEqual([
      { kind: "github", name_key: "acme/app" },
      { kind: "fake", name_key: "Acme/App" },
      { kind: "fake", name_key: "acme/app" },
    ]);
    const fake = await readRegistry(w.sql, 100, providerRules(FAKE));
    expect([...fake.runs.keys()].sort()).toEqual(["Acme/App", "acme/app"]);
    expect(Object.keys(fake.known).sort()).toEqual(["a", "b"].map((id) => bindingKey({ provider: FAKE, id })));
    const github = await readRegistry(w.sql, 100, GITHUB_RULES);
    expect([...github.runs.keys()]).toEqual(["acme/app"]);
    expect(Object.keys(github.known)).toEqual([bindingKey({ provider: GITHUB, id: "7" })]);
  });

  test("the report uses the provider's precision, case and name, and says who the provider is", () => {
    const record: NamedRecords = {
      name: "Acme/App",
      uses: { runs: 1 },
      oldest: 1500,
      newest: 1500,
      undated: false,
      runs: [],
      seen: [],
    };
    const read = { ok: true as const, id: "a", name: "Acme/App", providerCreatedAt: 1000 };
    const judge = (rules = providerRules(FAKE), over = {}) =>
      decideAll({ names: [record], known: {} }, [{ ...read, ...over }], rules)[0]!;
    // Exact to the millisecond there; GitHub's whole second may end after the record.
    expect(judge()).toMatchObject({ provider: FAKE, decision: "link", flags: ["unconfirmed"] });
    expect(judge(GITHUB_RULES).refusal).toBe("created_after_records");
    expect(judge(providerRules(FAKE), { name: "acme/app" }).flags).toContain("renamed");
    const known = { [bindingKey({ provider: FAKE, id: "a" })]: [{ name: "Old/Name", first: 1500, last: 1500 }] };
    const [other] = decideAll({ names: [record], known }, [read], providerRules(FAKE));
    expect(other!.detail).toContain("fake gives Acme/App as its current name.");
    expect([whyOf("GitHub").legal, whyOf("fake").signed_out]).toEqual([
      "GitHub will not serve this repository for legal reasons (451).",
      "fake rejected your sign-in (401). Sign in again from settings.",
    ]);
  });

  test.each([
    [401, "signed_out"],
    [403, "forbidden"],
    [404, "not_visible"],
    [429, "rate_limited"],
    [451, "legal"],
    [500, "read_failed"],
  ])("GitHub's %i is %s", async (status, reason) => {
    const read = await readRepositoryId("acme/app#1", "t", async () => new Response("{}", { status }));
    expect(read).toEqual({ ok: false, reason: reason as never, why: `HTTP ${status}` });
  });
});
