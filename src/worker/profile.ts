import { githubProfileKey, type Profile, type ProfileId, profileKey } from "@/core/profile.ts";
import type { Identity } from "@/presence/auth.ts";
import type { VaultStorage } from "@/worker/vault.ts";

/**
 * profileFor returns the profile of a verified identity, minting it on the first one. It is keyed on the GitHub account
 * ID, so a renamed login keeps its profile (the stored login follows the rename), and a login taken by another account
 * gets that account a new profile.
 */
export function profileFor(storage: VaultStorage, who: Identity, now: () => number = Date.now): Profile {
  const linked = storage.get<ProfileId>(githubProfileKey(who.userId));
  const existing = linked && storage.get<Profile>(profileKey(linked));
  if (existing) {
    if (existing.github.login === who.login) return existing;
    const renamed = { ...existing, github: { ...existing.github, login: who.login } };
    storage.put(profileKey(renamed.id), renamed);
    return renamed;
  }
  const at = now();
  const profile: Profile = {
    id: `prof_${crypto.randomUUID()}`,
    github: { accountId: who.userId, login: who.login, linkedAt: at },
    createdAt: at,
  };
  storage.put(profileKey(profile.id), profile);
  storage.put(githubProfileKey(who.userId), profile.id);
  return profile;
}
