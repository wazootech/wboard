import type { Address, MessageOwners, MessageRecord } from "@/core/message.ts";
import type { Identity } from "@/presence/auth.ts";
import { type Caller, reaches, type Registry } from "@/worker/mailbox.ts";

/** UserIdOf resolves a GitHub login to the account ID last verified for it, or undefined when it is unknown. */
export type UserIdOf = (login: string) => number | undefined;

/** Viewer is who reads a message: the verified account, and the address it speaks as (a person or one session). */
export interface Viewer {
  who: Identity;
  caller: Caller;
}

const same = (a: Address, b: Address) => a.kind === b.kind && a.id === b.id;

// The accounts behind an address now. A registered cloud session's ID is its own, so a lease that reuses it adds
// no owner; for a task, every holder counts: its leases and the live cloud sessions working on it.
function holders(to: Address, registry: Registry, idOf: UserIdOf): (number | undefined)[] {
  if (to.kind === "person") return [idOf(to.id)];
  const bySession = to.kind === "session";
  const cloud = registry.live.filter((record) => (bySession ? record.id : record.task) === to.id);
  if (bySession && cloud.length > 0) return cloud.map((record) => record.userId);
  const leases = registry.held.filter((record) => (bySession ? record.session : record.task) === to.id);
  return [...cloud.map((record) => record.userId), ...leases.map((record) => idOf(record.login))];
}

/**
 * stampOwners names the accounts that own a message as it is sent: the sender's own account, and whoever is behind
 * the recipient address right now. A recipient whose ID is unknown gets no owner, so its body fails closed on the
 * board (it still reaches the recipient's inbox, which goes by address).
 */
export function stampOwners(sender: Identity, to: Address, registry: Registry, idOf: UserIdOf): MessageOwners {
  const ids = holders(to, registry, idOf).filter((id): id is number => typeof id === "number");
  return { from: [sender.userId], to: [...new Set(ids)] };
}

/**
 * canReadBody says whether a viewer may read a message's body. A person reads the bodies their account owned a side
 * of when it was sent. A session reads only its own mail: what it sent and what reached its own inbox, and only when
 * its account owned that side. No org role adds anything. A message stored before owners were stamped shows its body
 * only to the person it is from or to, by address.
 */
export function canReadBody(message: MessageRecord, { who, caller }: Viewer): boolean {
  const { owners } = message;
  if (!owners)
    return caller.from.kind === "person" && [message.from, message.to].some((side) => same(side, caller.from));
  const sent = owners.from.includes(who.userId);
  const received = owners.to.includes(who.userId);
  if (caller.from.kind === "person") return sent || received;
  return (sent && same(message.from, caller.from)) || (received && reaches(caller, message.to));
}
