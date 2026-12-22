import { cloudDelivery, leaseDelivery } from "@/core/delivery.ts";
import type { Address, MessageRecord } from "@/core/message.ts";
import type { ProfileId } from "@/core/profile.ts";
import type { RunRecord } from "@/core/run.ts";
import type { RepoId } from "@/core/scm/types.ts";
import { delivers, type InboxAddress } from "@/worker/message-reach.ts";
import type { EvidenceView } from "@/core/seal/view.ts";
import type { LiveRun } from "@/presence/messages.ts";
import type { PresenceRecord } from "@/presence/types.ts";

/**
 * Caller is who a message call speaks for. A session registered to the caller's login (a lease it holds, or a cloud
 * session it pilots) sends as that session and reads its own and its tasks' messages. Anyone else sends and reads as
 * the person their token names.
 */
export interface Caller {
  from: Address;
  /** The addresses whose messages the caller reads and may acknowledge. */
  inbox: InboxAddress[];
}

/** Registry is what identifying a caller reads: the held leases and the live registered runs. */
export interface Registry {
  held: PresenceRecord[];
  live: RunRecord[];
  /** delegation reads a run's delegation status and spend, when the org's store is at hand. */
  delegation?: (id: string) => LiveRun["delegation"];
  /** repoOf reads the repository of a run from its registry row (#250). */
  repoOf?: (runId: string) => RepoId | undefined;
  /** evidence reads a run's evidence from the org's seals, when they are at hand (#313). */
  evidence?: (run: RunRecord) => EvidenceView | undefined;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** ProfileOfAccount finds the profile minted for a GitHub account, or undefined when none was. */
export type ProfileOfAccount = (userId: number) => ProfileId | undefined;

/**
 * identifyCaller works out who a verified account speaks for when it names `session`: its login and profile. It returns
 * undefined when that session is registered to someone else, so no one can send as another person's session. A lease
 * or cloud session also belongs to a profile when it has one, so an account that took over the holder's login is not
 * the holder.
 */
export function identifyCaller(
  login: string,
  profile: ProfileId,
  session: string,
  registry: Registry,
  accountProfile: ProfileOfAccount,
): Caller | undefined {
  const leases = registry.held.filter((record) => record.session === session);
  const cloud = registry.live.filter((record) => record.id === session);
  const owners = [...leases.map((record) => record.login), ...cloud.map((record) => record.pilot)];
  if (owners.some((owner) => !same(owner, login))) return undefined;
  const profiles = [...leases.map((record) => record.profile), ...cloud.map((record) => accountProfile(record.userId))];
  if (profiles.some((owner) => owner !== undefined && owner !== profile)) return undefined;
  if (!session || owners.length === 0) {
    const person: Address = { kind: "person", id: profile };
    return { from: person, inbox: [person] };
  }
  const held = [
    ...leases.map(({ task, repo }) => ({ task, repo })),
    ...cloud.map((record) => ({ task: record.task, repo: registry.repoOf?.(record.id) })),
  ];
  const tasks = new Map(held.map((one) => [`${one.task} ${one.repo ?? ""}`, one]));
  const from: Address = { kind: "session", id: session };
  const items = [...tasks.values()].map(({ task, repo }): InboxAddress => {
    return { kind: "task", id: task, ...(repo && { repo }) };
  });
  return { from, inbox: [from, ...items] };
}

/** liveSessions lists the org's live sessions: registered cloud sessions, then lease holders not already listed. */
export function liveSessions(registry: Registry): LiveRun[] {
  const listed = registry.live.map((record): LiveRun => {
    const delegation = record.delegation ? registry.delegation?.(record.delegation) : undefined;
    const evidence = registry.evidence?.(record)?.state;
    return {
      id: record.id,
      login: record.pilot,
      harness: record.harness,
      task: record.task,
      adapter: record.adapter,
      kind: record.kind,
      delivery: cloudDelivery(record.capabilities),
      ...(record.legacy && { legacy: true as const }),
      ...(delegation && { delegation }),
      ...(evidence && { evidence }),
    };
  });
  const ids = new Set(listed.map((session) => session.id));
  for (const record of registry.held) {
    if (ids.has(record.session)) continue;
    ids.add(record.session);
    const { session: id, login, harness, agent, task } = record;
    listed.push({ id, login, harness, task, ...(agent && { agent }), delivery: leaseDelivery(id) });
  }
  return listed;
}

/** reaches says whether a caller reads a message, by where it is addressed. */
export const reaches = (caller: Caller, message: Pick<MessageRecord, "to" | "toRepo">): boolean =>
  caller.inbox.some((address) => delivers(message, address));
