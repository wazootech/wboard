import type { Address, MessageRecord, Owner } from "@/core/message.ts";
import type { Profile, ProfileId } from "@/core/profile.ts";
import type { VaultStorage } from "@/worker/vault.ts";
import type { MessageStore } from "@/worker/messages.ts";

const holds = (side: "from" | "to") => `EXISTS (SELECT 1 FROM json_each(detail, '$.owners.${side}') WHERE value = ?)`;

const isLegacyPerson = (address: Address) => address.kind === "person" && !address.id.startsWith("prof_");

/**
 * adoptOnce adopts a profile's legacy messages the first time it verifies here, and never again (#222).
 */
export function adoptOnce(kv: VaultStorage, store: MessageStore, profile: Profile): void {
  const marker = `adopted:${profile.id}`;
  if (kv.get(marker)) return;
  adoptMessages(store, profile.id, profile.github.accountId);
  kv.put(marker, true);
}

/**
 * adoptMessages rewrites one account's legacy keys on stored messages to its profile (#222). It keys on the account ID
 * alone, never on a login: a side whose stamped owners hold `userId` has that owner swapped for the profile, and a
 * person address on that side (the old login) becomes the profile. So a login another account has since taken, or one
 * its holder renamed away from, reaches nothing it did not own. A message stamped with no owners (before #160) names
 * no account, so no one adopts it: it stays under its login address, which no profile reads. Each record is read, then
 * written under its new key. It returns how many messages it rewrote.
 */
export function adoptMessages(store: MessageStore, profile: ProfileId, userId: number): number {
  const swap = (owners: Owner[]) => owners.map((owner) => (owner === userId ? profile : owner));
  const side = (owners: Owner[], address: Address): [Owner[], Address] =>
    owners.includes(userId)
      ? [swap(owners), isLegacyPerson(address) ? { kind: "person", id: profile } : address]
      : [owners, address];
  return store.rewrite(`WHERE ${holds("from")} OR ${holds("to")}`, [userId, userId], (message): MessageRecord => {
    const { owners } = message;
    if (!owners) return message;
    const [from, fromAddress] = side(owners.from, message.from);
    const [to, toAddress] = side(owners.to, message.to);
    return { ...message, from: fromAddress, to: toAddress, owners: { from, to } };
  });
}
