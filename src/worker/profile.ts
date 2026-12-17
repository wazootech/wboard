import type { Profile, ProfileId } from "@/core/profile.ts";
import type { Identity } from "@/presence/auth.ts";
import { knownUserId } from "@/worker/known-users.ts";
import type { VaultStorage } from "@/worker/vault.ts";

/** profileKey is where a Profile is stored in an org's Durable Object KV. */
export const profileKey = (id: ProfileId): string => `profile:${id}`;

/** githubProfileKey is where the ProfileId of a GitHub account is stored, keyed on the account ID and never the login. */
export const githubProfileKey = (accountId: number): string => `github-profile:${accountId}`;

/** profileOfAccount returns the profile minted for a GitHub account here, or undefined when it never reached this board. */
export const profileOfAccount = (storage: VaultStorage, accountId: number): ProfileId | undefined =>
  storage.get<ProfileId>(githubProfileKey(accountId));

/** profileOfLogin returns the profile of the account last verified under a login here, or undefined when none was. */
export function profileOfLogin(storage: VaultStorage, login: string): ProfileId | undefined {
  const accountId = knownUserId(storage, login);
  return accountId === undefined ? undefined : profileOfAccount(storage, accountId);
}

/** ProfileOptions tunes profileFor. */
export interface ProfileOptions {
  /** refreshLogin writes a changed login over the stored one. Off for a login that may be older than the stored one. */
  refreshLogin?: boolean;
}

/**
 * profileFor returns the profile of an identity, minting it on the first one. It is keyed on the GitHub account ID, so
 * a renamed login keeps its profile (the stored login follows the rename, unless `refreshLogin` is false), and a login
 * taken by another account gets that account a new profile. A linked ID whose record is missing is rebuilt under that
 * same ID, never replaced, so records keyed on it stay reachable.
 */
export function profileFor(
  storage: VaultStorage,
  who: Identity,
  now: () => number = Date.now,
  { refreshLogin = true }: ProfileOptions = {},
): Profile {
  const linked = storage.get<ProfileId>(githubProfileKey(who.userId));
  const existing = linked && storage.get<Profile>(profileKey(linked));
  if (existing) {
    if (!refreshLogin || existing.github.login === who.login) return existing;
    const renamed = { ...existing, github: { ...existing.github, login: who.login } };
    storage.put(profileKey(renamed.id), renamed);
    return renamed;
  }
  const at = now();
  const profile: Profile = {
    id: linked ?? `prof_${crypto.randomUUID()}`,
    github: { accountId: who.userId, login: who.login, linkedAt: at },
    createdAt: at,
  };
  storage.put(profileKey(profile.id), profile);
  if (!linked) storage.put(githubProfileKey(who.userId), profile.id);
  return profile;
}
