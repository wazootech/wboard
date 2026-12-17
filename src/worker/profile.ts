import { githubProfileKey, type Profile, type ProfileId, profileKey } from "@/core/profile.ts";
import type { Identity } from "@/presence/auth.ts";
import type { VaultStorage } from "@/worker/vault.ts";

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
