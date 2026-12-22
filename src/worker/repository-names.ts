import type { ProviderRules } from "@/core/scm/naming.ts";
import type { RepoId } from "@/core/scm/types.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** NameRules are the provider of a sighting and which spellings of a name are one there. */
type NameRules = Pick<ProviderRules, "provider" | "nameKey">;

/**
 * seeName records that a repository was seen under a name. A period goes on only while it is the latest both for its
 * repository and for its name. Anything seen in between, a rename or another holder of the name, starts a new one. An
 * answer read before the latest sighting of the name but stored after it says nothing new about who holds the name
 * now, so it is left out.
 */
export function seeName(sql: SpendSql, rules: NameRules, repo: RepoId, name: string, at: number): void {
  const { kind, instance } = rules.provider;
  const rows = (query: string, ...bindings: (string | number)[]) => sql.exec(query, ...bindings).toArray();
  const key = rules.nameKey(name);
  const own = rows("SELECT seq FROM repository_names WHERE repo_id = ? ORDER BY seq DESC LIMIT 1", repo)[0];
  const held = rows(
    `SELECT seq, last_seen FROM repository_names WHERE kind = ? AND instance = ? AND name_key = ?
     ORDER BY seq DESC LIMIT 1`,
    kind,
    instance,
    key,
  )[0];
  if (held && at < Number(held.last_seen)) return;
  if (own && held && own.seq === held.seq) {
    rows("UPDATE repository_names SET name = ?, last_seen = ? WHERE seq = ?", name, at, Number(own.seq));
    return;
  }
  rows(
    `INSERT INTO repository_names (kind, instance, name, name_key, repo_id, first_seen, last_seen)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    kind,
    instance,
    name,
    key,
    repo,
    at,
    at,
  );
}
