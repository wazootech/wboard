import type { Address, MessageOwners, MessageRecord, Owner } from "@/core/message.ts";
import type { ProfileId } from "@/core/profile.ts";
import type { RepoId } from "@/core/scm/types.ts";
import { sameTask } from "@/core/task.ts";
import type { InboxAddress } from "@/worker/message-reach.ts";
import type { Identity } from "@/presence/auth.ts";
import { type Caller, reaches, type Registry } from "@/worker/mailbox.ts";

/** Profiles is what the message API knows of people: the profiles minted on this board, found by login or account ID. */
export interface Profiles {
  /** of returns the profile of a verified identity. */
  of(who: Identity): ProfileId;
  /** login finds the profile of the account last verified under a login, or undefined when it never reached this board. */
  login(login: string): ProfileId | undefined;
  /** account finds the profile of a GitHub account, or undefined when it never reached this board. */
  account(userId: number): ProfileId | undefined;
  /** has says whether a profile with this ID was minted on this board. */
  has(id: string): boolean;
  /** name is the login a profile last linked, to show beside its ID; a display label, never a key. */
  name(id: string): string | undefined;
}

/** Viewer is who reads a message: the verified account, its profile, and the address it speaks as (a person or one session). */
export interface Viewer {
  who: Identity;
  profile: ProfileId;
  caller: Caller;
  /** name finds the login to show beside a profile ID, when the message is shown. */
  name?: (id: string) => string | undefined;
}

/** labelled adds the login of each person it names, so a reader can tell who wrote. It changes no key. */
export function labelled(message: MessageRecord, name?: Viewer["name"]): MessageRecord {
  if (!name) return message;
  const tag = (address: Address): Address => {
    const label = address.kind === "person" ? name(address.id) : undefined;
    return label === undefined ? address : { ...address, label };
  };
  return { ...message, from: tag(message.from), to: tag(message.to) };
}

const same = (a: Address, b: Address) => a.kind === b.kind && a.id === b.id;

// The people behind an address now. A registered cloud session's ID is its own, so a lease that reuses it adds
// no owner; for a task, every holder counts: its leases and the live cloud sessions working on it.
function holders(to: InboxAddress, registry: Registry, profiles: Profiles): (ProfileId | undefined)[] {
  if (to.kind === "person") return [to.id as ProfileId];
  const bySession = to.kind === "session";
  const item = (task: string, repo?: RepoId) => sameTask(task, repo, to.id, to.repo);
  const cloud = registry.live.filter((r) => (bySession ? r.id === to.id : item(r.task, registry.repoOf?.(r.id))));
  const ofCloud = cloud.map((record) => profiles.account(record.userId));
  if (bySession && cloud.length > 0) return ofCloud;
  const leases = registry.held.filter((r) => (bySession ? r.session === to.id : item(r.task, r.repo)));
  // A lease owns by the profile stamped when it was claimed, never by its login: a lease claimed before profiles has none.
  return [...ofCloud, ...leases.map((record) => record.profile)];
}

/**
 * stampOwners names the people who own a message as it is sent: the sender, and whoever is behind the recipient
 * address right now. A recipient with no profile gets no owner, so its body fails closed on the board (it still
 * reaches the recipient's inbox, which goes by address).
 */
export function stampOwners(
  sender: ProfileId,
  to: InboxAddress,
  registry: Registry,
  profiles: Profiles,
): MessageOwners {
  const ids = holders(to, registry, profiles).filter((id): id is ProfileId => id !== undefined);
  return { from: [sender], to: [...new Set(ids)] };
}

/**
 * canReadBody says whether a viewer may read a message's body. A person reads the bodies their profile owned a side
 * of when it was sent. A session reads only its own mail: what it sent and what reached its own inbox, and only when
 * its profile owned that side. No org role adds anything. A message stored before owners were stamped shows its body
 * only to the person it is from or to, by address.
 */
export function canReadBody(message: MessageRecord, { who, profile, caller }: Viewer): boolean {
  const { owners } = message;
  if (!owners)
    return caller.from.kind === "person" && [message.from, message.to].some((side) => same(side, caller.from));
  // A legacy owner is an account ID, read here until the store rewrites it to the profile ID.
  const owns = (side: Owner[]) => side.includes(profile) || side.includes(who.userId);
  const sent = owns(owners.from);
  const received = owns(owners.to);
  if (caller.from.kind === "person") return sent || received;
  return (sent && same(message.from, caller.from)) || (received && reaches(caller, message));
}
