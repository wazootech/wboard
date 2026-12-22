import { storableBindingProblem } from "@/core/scm/check.ts";
import { mintRepoId } from "@/core/scm/repository.ts";
import type { BindingRef, ProviderRef, RepoId, RepoRef } from "@/core/scm/types.ts";
import type { LogSql } from "@/worker/event-log.ts";
import type { RegisteredRepository, Sighting } from "@/worker/repository-shapes.ts";
import { createRepositoryTables } from "@/worker/repository-tables.ts";

type Row = Record<string, unknown>;

const providerOf = (row: Row): ProviderRef => ({ kind: String(row.kind), instance: String(row.instance) });

/**
 * RepositoryRegistry is an org's repositories in its PresenceObject (#250): a wboard ID for each, found by the
 * provider's own ID, and the names it was seen under. Nothing is removed, and names compare ignoring case.
 */
export class RepositoryRegistry {
  constructor(
    private readonly sql: LogSql,
    private readonly now: () => number = Date.now,
  ) {
    createRepositoryTables(sql);
  }

  /** record stores a sighting and returns the repository's ref, the same ID for the same binding every time. */
  record({ provider, id, name }: Sighting): RepoRef {
    const binding: BindingRef = { provider: { kind: provider.kind, instance: provider.instance }, id };
    const problem = storableBindingProblem(binding, "repository sighting");
    if (problem) throw new Error(problem);
    if (typeof name !== "string" || name.length > 200 || !/^[^/\s]+\/[^/\s]+$/.test(name))
      throw new Error("repository sighting has no owner/repo name");
    return this.sql.transactionSync(() => {
      const at = this.now();
      const repo = this.bound(binding) ?? this.mint(binding, at);
      this.see(binding.provider, repo, name, at);
      return { repo, binding };
    });
  }

  /** byId returns the repository with this ID, or undefined. */
  byId(id: RepoId): RegisteredRepository | undefined {
    const found = this.rows("SELECT created_at FROM repositories WHERE id = ?", id)[0];
    if (!found) return undefined;
    const bindings = this.rows("SELECT * FROM repository_bindings WHERE repo_id = ? ORDER BY bound_at", id);
    const names = this.rows("SELECT * FROM repository_names WHERE repo_id = ? ORDER BY seq", id);
    return {
      id,
      createdAt: Number(found.created_at),
      bindings: bindings.map((b) => ({
        ref: { provider: providerOf(b), id: String(b.binding_id) },
        boundAt: Number(b.bound_at),
      })),
      names: names.map((n) => ({
        provider: providerOf(n),
        name: String(n.name),
        firstSeen: Number(n.first_seen),
        lastSeen: Number(n.last_seen),
      })),
    };
  }

  /** byBinding returns the repository a provider's ID is bound to, or undefined. */
  byBinding(binding: BindingRef): RegisteredRepository | undefined {
    const id = this.bound(binding);
    return id && this.byId(id);
  }

  /**
   * byName returns the repository seen under a name at a time, or undefined when no period covers it. It never
   * guesses, so a time before, between or after the sightings finds nothing.
   */
  byName(provider: ProviderRef, name: string, at: number): RegisteredRepository | undefined {
    const row = this.rows(
      `SELECT repo_id FROM repository_names WHERE kind = ? AND instance = ? AND name_key = ?
       AND first_seen <= ? AND last_seen >= ? ORDER BY seq DESC LIMIT 1`,
      provider.kind,
      provider.instance,
      name.toLowerCase(),
      at,
      at,
    )[0];
    return row && this.byId(row.repo_id as RepoId);
  }

  private rows(query: string, ...bindings: (string | number)[]): Row[] {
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
  // rename or another holder of the name, starts a new one.
  private see({ kind, instance }: ProviderRef, repo: RepoId, name: string, at: number): void {
    const key = name.toLowerCase();
    const own = this.rows("SELECT seq FROM repository_names WHERE repo_id = ? ORDER BY seq DESC LIMIT 1", repo)[0];
    const held = this.rows(
      "SELECT seq FROM repository_names WHERE kind = ? AND instance = ? AND name_key = ? ORDER BY seq DESC LIMIT 1",
      kind,
      instance,
      key,
    )[0];
    if (own && held && own.seq === held.seq) {
      this.rows(
        "UPDATE repository_names SET name = ?, last_seen = MAX(last_seen, ?) WHERE seq = ?",
        name,
        at,
        Number(own.seq),
      );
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
