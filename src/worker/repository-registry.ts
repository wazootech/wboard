import { idProblem, storableBindingProblem } from "@/core/scm/check.ts";
import { providerRules, type ProviderRules } from "@/core/scm/naming.ts";
import { mintRepoId } from "@/core/scm/repository.ts";
import type { BindingRef, ProviderRef, RepoId, RepoRef } from "@/core/scm/types.ts";
import type { LogSql } from "@/worker/event-log.ts";
import { registeredRepository } from "@/worker/repository-lookup.ts";
import { keepRunRepository, runRepository } from "@/worker/repository-runs.ts";
import type { RegisteredRepository, RunRepository, Sighting } from "@/worker/repository-shapes.ts";
import { createRepositoryTables } from "@/worker/repository-tables.ts";

type Row = Record<string, unknown>;

/**
 * RepositoryRegistry is an org's repositories in its PresenceObject (#250): a wboard ID for each, found by the
 * provider's own ID, and the names it was seen under. Nothing is removed, and each provider's rules say what a name is and which spellings are one.
 */
export class RepositoryRegistry {
  constructor(
    private readonly sql: LogSql,
    private readonly now: () => number = Date.now,
    private readonly rules: (provider: ProviderRef) => ProviderRules = providerRules,
  ) {
    createRepositoryTables(sql);
  }

  /**
   * record stores a run's repository and the sighting of it in one step, and returns the repository's ref: the same ID
   * for the same binding every time. A run already recorded changes nothing, and is refused for another repository.
   */
  record(sighting: Sighting): RepoRef {
    const { provider, id, name, askedName, runId, readAt } = sighting;
    const binding: BindingRef = { provider: { kind: provider.kind, instance: provider.instance }, id };
    const problem = storableBindingProblem(binding, "repository sighting") ?? idProblem(runId);
    if (problem) throw new Error(problem);
    const { isName } = this.rules(binding.provider);
    if (!isName(name) || !isName(askedName)) throw new Error("repository sighting has no owner/repo name");
    if (!Number.isSafeInteger(readAt)) throw new Error("repository sighting has no read time");
    return this.sql.transactionSync(() => {
      const known = this.byRun(runId);
      if (known) {
        if (known.repo !== this.bound(binding)) throw new Error("this run already has another repository");
        return { repo: known.repo, binding };
      }
      const at = this.now();
      const repo = this.bound(binding) ?? this.mint(binding, at);
      const made = Number.isSafeInteger(sighting.providerCreatedAt) ? sighting.providerCreatedAt : null;
      this.rows(
        "UPDATE repositories SET provider_created_at = COALESCE(provider_created_at, ?) WHERE id = ?",
        made,
        repo,
      );
      // The Worker's clock may run ahead. A time later than now would hold the name against later sightings.
      this.see(binding.provider, repo, name, Math.min(readAt, at));
      keepRunRepository(this.sql, runId, { repo, askedName, at });
      return { repo, binding };
    });
  }

  /**
   * identify returns the ID of the repository a provider's ID names, minting one for a repository new here. It records
   * no name: a person's approval is not a sighting.
   */
  identify(binding: BindingRef, providerCreatedAt: number | null): RepoId {
    const problem = storableBindingProblem(binding, "repository link");
    if (problem) throw new Error(problem);
    const known = this.bound(binding);
    if (known) return known;
    const repo = this.mint(binding, this.now());
    this.rows("UPDATE repositories SET provider_created_at = ? WHERE id = ?", providerCreatedAt, repo);
    return repo;
  }

  /** byRun returns the repository a run was started on, or undefined when none was recorded. */
  byRun(runId: string): RunRepository | undefined {
    return runRepository(this.sql, runId);
  }

  /** byId returns the repository with this ID, or undefined. */
  byId(id: RepoId): RegisteredRepository | undefined {
    return registeredRepository(this.sql, id);
  }

  /** byBinding returns the repository a provider's ID is bound to, or undefined. */
  byBinding(binding: BindingRef): RegisteredRepository | undefined {
    const id = this.bound(binding);
    return id && this.byId(id);
  }

  /**
   * byName returns the repository seen under a name at a time, or undefined when no period covers it or the periods of
   * more than one repository do. A time before, between or after the sightings finds nothing. A period is only what
   * was seen at its two ends: another holder of the name in between two sightings is not seen.
   */
  byName(provider: ProviderRef, name: string, at: number): RegisteredRepository | undefined {
    const rows = this.rows(
      `SELECT DISTINCT repo_id FROM repository_names WHERE kind = ? AND instance = ? AND name_key = ?
       AND first_seen <= ? AND last_seen >= ?`,
      provider.kind,
      provider.instance,
      this.rules(provider).nameKey(name),
      at,
      at,
    );
    return rows.length === 1 ? this.byId(rows[0]?.repo_id as RepoId) : undefined;
  }

  private rows(query: string, ...bindings: (string | number | null)[]): Row[] {
    return this.sql.exec(query, ...bindings).toArray() as Row[];
  }

  private bound({ provider, id }: BindingRef): RepoId | undefined {
    const row = this.rows(
      "SELECT repo_id FROM repository_bindings WHERE kind = ? AND instance = ? AND binding_id = ?",
      provider.kind,
      provider.instance,
      id,
    )[0];
    return row?.repo_id as RepoId | undefined;
  }

  private mint({ provider, id }: BindingRef, at: number): RepoId {
    const repo = mintRepoId();
    this.rows("INSERT INTO repositories (id, created_at) VALUES (?, ?)", repo, at);
    this.rows(
      "INSERT INTO repository_bindings (kind, instance, binding_id, repo_id, bound_at) VALUES (?, ?, ?, ?, ?)",
      provider.kind,
      provider.instance,
      id,
      repo,
      at,
    );
    return repo;
  }

  // A period goes on only while it is the latest both for its repository and for its name. Anything seen in between, a
  // rename or another holder of the name, starts a new one. An answer read before the latest sighting of the name but
  // stored after it says nothing new about who holds the name now, so it is left out.
  private see(provider: ProviderRef, repo: RepoId, name: string, at: number): void {
    const { kind, instance } = provider;
    const key = this.rules(provider).nameKey(name);
    const own = this.rows("SELECT seq FROM repository_names WHERE repo_id = ? ORDER BY seq DESC LIMIT 1", repo)[0];
    const held = this.rows(
      `SELECT seq, last_seen FROM repository_names WHERE kind = ? AND instance = ? AND name_key = ?
       ORDER BY seq DESC LIMIT 1`,
      kind,
      instance,
      key,
    )[0];
    if (held && at < Number(held.last_seen)) return;
    if (own && held && own.seq === held.seq) {
      this.rows("UPDATE repository_names SET name = ?, last_seen = ? WHERE seq = ?", name, at, Number(own.seq));
      return;
    }
    this.rows(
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
}
