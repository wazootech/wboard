import type { Identity } from "@/presence/auth.ts";
import type { VaultStorage } from "@/worker/vault.ts";

const key = (login: string) => `user:${login.toLowerCase()}`;

/**
 * rememberUser records the GitHub account ID a verified login has now, in an org's PresenceObject, so a later send can
 * stamp a lease holder or a person address with an ID (#160). A login renamed and taken by someone else maps to the
 * new account from their first verified request on.
 */
export function rememberUser(storage: VaultStorage, who: Identity): void {
  if (storage.get<number>(key(who.login)) !== who.userId) storage.put(key(who.login), who.userId);
}

/** knownUserId returns the account ID last verified for a login here, or undefined when it never reached this board. */
export const knownUserId = (storage: VaultStorage, login: string): number | undefined =>
  storage.get<number>(key(login));
