import { type Approval, type ProposedLink, type RepositoryLink } from "@/core/scm/link.ts";
import type { EventDraft } from "@/core/log/types.ts";
import type { EventLog } from "@/worker/event-log.ts";
import { createLinkTables, LINKS_TABLE } from "@/worker/link-tables.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import type { SpendSql } from "@/worker/spend.ts";

type Row = Record<string, string | number | null>;

/** LinkConflict refuses an approval that would give a name another repository for a period that already has one. */
export class LinkConflict extends Error {}

const linkOf = (r: Row) =>
  ({
    id: r.id,
    kind: r.kind,
    instance: r.instance,
    name: r.name,
    repo: r.repo_id,
    providerId: r.provider_id,
    repoName: r.repo_name,
    from: r.from_at,
    to: r.to_at,
    rows: JSON.parse(String(r.rows)),
    flags: JSON.parse(String(r.flags)),
    approvedBy: r.approved_by,
    approvedLogin: r.approved_login,
    approvedAt: r.approved_at,
    digest: r.digest,
    withdrawnBy: r.withdrawn_by,
    withdrawnLogin: r.withdrawn_login,
    withdrawnAt: r.withdrawn_at,
  }) as RepositoryLink;

/** storedLinks is every link, newest first. It only reads: it makes no table. */
export function storedLinks(sql: SpendSql): RepositoryLink[] {
  if (sql.exec("SELECT 1 FROM sqlite_master WHERE name = ?", LINKS_TABLE).toArray().length === 0) return [];
  return (sql.exec(`SELECT * FROM ${LINKS_TABLE} ORDER BY id DESC`).toArray() as Row[]).map(linkOf);
}

/** sameName says whether two links or proposals are of one name on one provider instance. */
const sameName = (a: RepositoryLink, b: { name: string; kind: string; instance: string }) =>
  a.name === b.name && a.kind === b.kind && a.instance === b.instance;

/** event is a decision about links, made by a person. It names no repository, only counts, a digest and wboard's IDs. */
function event(profile: string, at: number, detail: EventDraft["detail"]): EventDraft {
  const none = { work_item: null, run_id: null, attempt_id: null, delegation_id: null, message_id: null };
  return {
    kind: "decision_recorded",
    actor: { kind: "human", profile_id: profile, agent_profile_id: null },
    subject: { ...none, verdict_id: null, checkpoint_id: null, target_run_id: null, supersedes_seq: null },
    terminal_code: null,
    failure_reason: null,
    activity: null,
    definition_hash: null,
    observed_at: at,
    detail,
    content_hashes: [],
    sensitive: null,
  };
}

/** add stores one link unless one for the same repository already covers it, and says whether it did. */
function add(log: EventLog, approval: Approval, link: ProposedLink, at: number): boolean {
  const registry = new RepositoryRegistry(log.sql, () => at);
  const { provider, name } = link;
  const binding = { provider, id: link.providerId };
  const to = approval.cutoff.at;
  const mine = storedLinks(log.sql).filter((l) => sameName(l, { name, ...provider }));
  // The list was made at its cutoff: whoever saw it had not seen a later withdrawal.
  if (mine.some((l) => l.withdrawnAt !== null && l.withdrawnAt >= to))
    throw new LinkConflict(`${name} was withdrawn after this list was made. Load the page again.`);
  const overlapping = mine.filter((l) => l.withdrawnAt === null && l.from <= to && link.from <= l.to);
  const known = registry.byBinding(binding)?.id;
  if (overlapping.some((l) => l.repo !== known))
    throw new LinkConflict(
      `${name} is already linked to another repository for part of this time. Withdraw that link first, or leave this name out.`,
    );
  if (overlapping.some((l) => l.from <= link.from && to <= l.to)) return false;
  const repo = registry.identify(binding, link.providerCreatedAt);
  const { userId, login } = approval.by;
  log.sql.exec(
    `INSERT INTO ${LINKS_TABLE} (kind, instance, name, repo_id, provider_id, repo_name, from_at, to_at, rows, flags,
     approved_by, approved_login, approved_at, digest) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    provider.kind,
    provider.instance,
    name,
    repo,
    link.providerId,
    link.currentName,
    link.from,
    to,
    JSON.stringify(approval.cutoff.rows),
    JSON.stringify(link.flags),
    userId,
    login,
    at,
    approval.digest,
  );
  return true;
}

/** approveLinks stores an approved list, all of it or none, with one log event, and returns how many were new. */
export function approveLinks(log: EventLog, approval: Approval, profile: string, at = Date.now()): number {
  return log.transactionSync(() => {
    createLinkTables(log.sql);
    const added = approval.links.filter((link) => add(log, approval, link, at)).length;
    const detail = { decision: "repository_links_approved", digest: approval.digest, links: added };
    if (added > 0) log.append(event(profile, at, detail));
    return added;
  });
}

/**
 * withdrawLink ends every active link for the name and repository of link `id`, keeping the rows, and returns how many;
 * undefined when there is no such link. A link already withdrawn changes nothing. Nothing hashed depends on a link yet,
 * so it can be taken back; a slice that writes one into a hash has to settle that first (#250, S9).
 */
export function withdrawLink(
  log: EventLog,
  id: number,
  by: Approval["by"],
  profile: string,
  at = Date.now(),
): number | undefined {
  return log.transactionSync(() => {
    const links = storedLinks(log.sql);
    const link = links.find((l) => l.id === id);
    if (!link) return undefined;
    if (link.withdrawnAt !== null) return 0;
    const same = links.filter((l) => sameName(l, link) && l.repo === link.repo && l.withdrawnAt === null);
    for (const each of same)
      log.sql.exec(
        `UPDATE ${LINKS_TABLE} SET withdrawn_by = ?, withdrawn_login = ?, withdrawn_at = ? WHERE id = ?`,
        by.userId,
        by.login,
        at,
        each.id,
      );
    const detail = { decision: "repository_link_withdrawn", repository_id: link.repo, links: same.length };
    log.append(event(profile, at, detail));
    return same.length;
  });
}
