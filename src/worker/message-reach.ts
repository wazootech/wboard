import { type Address, addressKey, type MessageRecord } from "@/core/message.ts";
import { onlyOf } from "@/core/scm/belongs.ts";
import type { RepoId } from "@/core/scm/types.ts";
import { sameTask } from "@/core/task.ts";
import type { Registry } from "@/worker/mailbox.ts";

/** InboxAddress is an address a reader takes mail at. A work item's carries its holder's repository, when known. */
export type InboxAddress = Address & { repo?: RepoId };

/** delivers says whether mail reaches an address: under either name of one repository, never another's (#250). */
export function delivers({ to, toRepo }: Pick<MessageRecord, "to" | "toRepo">, address: InboxAddress): boolean {
  if (address.kind !== to.kind) return false;
  return to.kind === "task" ? sameTask(to.id, toRepo, address.id, address.repo) : address.id === to.id;
}

/**
 * addressed is the SQL condition that reads every message these addresses may take, and its bindings. Mail stamped with
 * a reader's repository may be under another of its names; `delivers` then decides each row.
 */
export function addressed(to: InboxAddress[]): { where: string; bindings: string[] } {
  const marks = to.map(() => "?").join(", ");
  const known = to.filter((a) => a.kind === "task" && a.repo);
  const renamed = known.map(() => " OR (json_extract(detail, '$.toRepo') = ? AND recipient LIKE ?)").join("");
  const stamped = known.flatMap((a) => [a.repo as string, addressKey({ kind: a.kind, id: `%#${a.id.split("#")[1]}` })]);
  return { where: `recipient IN (${marks})${renamed}`, bindings: [...to.map(addressKey), ...stamped] };
}

/** repoOfTask is the repository that the holders of this very name prove, or undefined when none or two do. */
export function repoOfTask(registry: Registry, task: string): RepoId | undefined {
  const leases = registry.held.filter((record) => record.task === task).map((record) => record.repo);
  const runs = registry.live.filter((record) => record.task === task).map((record) => registry.repoOf?.(record.id));
  const one = onlyOf([...leases, ...runs].filter((repo) => repo !== undefined));
  return one === "none" || one === "unclear" ? undefined : one;
}

/** withRepos gives each work item address its repository: that of a run asked for beside it, else its holders'. */
export function withRepos(to: Address[], registry: Registry): InboxAddress[] {
  const asked = new Set(to.filter((a) => a.kind === "session").map((a) => a.id));
  const beside = registry.live.filter((record) => asked.has(record.id));
  return to.map((address) => {
    if (address.kind !== "task") return address;
    const run = beside.find((record) => record.task === address.id);
    const repo = (run && registry.repoOf?.(run.id)) ?? repoOfTask(registry, address.id);
    return repo ? { ...address, repo } : address;
  });
}
