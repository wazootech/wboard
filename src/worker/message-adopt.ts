import { type Address, addressKey, type MessageRecord, type Owner } from "@/core/message.ts";
import type { ProfileId } from "@/core/profile.ts";
import type { MessageStore } from "@/worker/messages.ts";

/**
 * adoptMessages rewrites one person's legacy keys on stored messages to their profile (#222): the account ID in owners,
 * and the login in person addresses. It reads each old record and writes it under the new key, so none becomes
 * unreadable. It returns how many messages it rewrote.
 */
export function adoptMessages(store: MessageStore, profile: ProfileId, userId: number, login: string): number {
  const old = addressKey({ kind: "person", id: login.toLowerCase() });
  const swapOwners = (side: Owner[]) => side.map((owner) => (owner === userId ? profile : owner));
  const swapAddress = (address: Address): Address =>
    addressKey(address) === old ? { kind: "person", id: profile } : address;
  let rewritten = 0;
  for (const message of store.query("WHERE sender = ? OR recipient = ? OR detail LIKE '%\"owners\"%'", old, old)) {
    const { owners } = message;
    const next: MessageRecord = {
      ...message,
      from: swapAddress(message.from),
      to: swapAddress(message.to),
      ...(owners && { owners: { from: swapOwners(owners.from), to: swapOwners(owners.to) } }),
    };
    if (JSON.stringify(next) === JSON.stringify(message)) continue;
    store.save(next);
    rewritten++;
  }
  return rewritten;
}
