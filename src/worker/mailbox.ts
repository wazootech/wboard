import { cloudDelivery, leaseDelivery } from "@/core/delivery.ts";
import type { Address, MessageRecord } from "@/core/message.ts";
import type { SessionRecord } from "@/core/session.ts";
import type { LiveSession } from "@/presence/messages.ts";
import type { PresenceRecord } from "@/presence/types.ts";

/**
 * Caller is who a message call speaks for. A session registered to the caller's login (a lease it holds, or a cloud
 * session it pilots) sends as that session and reads its own and its tasks' messages. Anyone else sends and reads as
 * the person their token names.
 */
export interface Caller {
  from: Address;
  /** The addresses whose messages the caller reads and may acknowledge. */
  inbox: Address[];
}

/** Registry is what identifying a caller reads: the held leases and the live registered sessions. */
export interface Registry {
  held: PresenceRecord[];
  live: SessionRecord[];
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * identifyCaller works out who a verified login speaks for when it names `session`. It returns undefined when that
 * session is registered to someone else, so no one can send as another person's session.
 */
export function identifyCaller(login: string, session: string, registry: Registry): Caller | undefined {
  const leases = registry.held.filter((record) => record.session === session);
  const cloud = registry.live.filter((record) => record.id === session);
  const owners = [...leases.map((record) => record.login), ...cloud.map((record) => record.pilot)];
  if (owners.some((owner) => !same(owner, login))) return undefined;
  if (!session || owners.length === 0) {
    const person: Address = { kind: "person", id: login.toLowerCase() };
    return { from: person, inbox: [person] };
  }
  const tasks = new Set([...leases, ...cloud].map((record) => record.task));
  const from: Address = { kind: "session", id: session };
  return { from, inbox: [from, ...[...tasks].map((task): Address => ({ kind: "task", id: task }))] };
}

/** liveSessions lists the org's live sessions: registered cloud sessions, then lease holders not already listed. */
export function liveSessions(registry: Registry): LiveSession[] {
  const listed = registry.live.map((record): LiveSession => ({
    id: record.id,
    login: record.pilot,
    harness: record.harness,
    task: record.task,
    adapter: record.adapter,
    delivery: cloudDelivery(record.capabilities),
  }));
  const ids = new Set(listed.map((session) => session.id));
  for (const record of registry.held) {
    if (ids.has(record.session)) continue;
    ids.add(record.session);
    const { session: id, login, harness, agent, task } = record;
    listed.push({ id, login, harness, task, ...(agent && { agent }), delivery: leaseDelivery(id) });
  }
  return listed;
}

/** reaches says whether a caller reads messages sent to an address. */
export const reaches = (caller: Caller, to: Address): boolean =>
  caller.inbox.some((address) => address.kind === to.kind && address.id === to.id);

/**
 * MessageView is a message as the board shows it to someone: its metadata always, and its body only to a participant
 * or an owning account. `bodyHidden` marks a message whose body was withheld.
 */
export type MessageView = Omit<MessageRecord, "body" | "idempotencyKey"> & { body?: string; bodyHidden?: true };

/**
 * ownedAddresses lists what a login owns: its own person address, the sessions registered to it, and their tasks.
 * It reads no role: an org owner or admin owns only what they registered.
 */
export function ownedAddresses(login: string, registry: Registry): Address[] {
  const held = registry.held.filter((record) => same(record.login, login));
  const live = registry.live.filter((record) => same(record.pilot, login));
  const sessions = [...held.map((record) => record.session), ...live.map((record) => record.id)];
  const tasks = [...held, ...live].map((record) => record.task);
  return [
    { kind: "person", id: login.toLowerCase() },
    ...sessions.map((id): Address => ({ kind: "session", id })),
    ...tasks.map((id): Address => ({ kind: "task", id })),
  ];
}

/** viewMessage shows a message to a caller: the body only when the message is from or to an address they own. */
export function viewMessage(message: MessageRecord, owned: Address[]): MessageView {
  const { body, idempotencyKey: _key, ...metadata } = message;
  const involved = [message.from, message.to].some((side) =>
    owned.some((address) => address.kind === side.kind && address.id === side.id),
  );
  return involved ? { ...metadata, body } : { ...metadata, bodyHidden: true };
}
