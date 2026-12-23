import type { Profile, ProfileId } from "@/core/profile.ts";
import { githubIdentity } from "@/core/scm/github.ts";
import type { LinkedIdentityRef } from "@/core/scm/types.ts";
import type { Identity } from "@/presence/auth.ts";
import { knownUserId } from "@/worker/known-users.ts";
import type { VaultStorage } from "@/worker/vault.ts";

/** profileKey is where a Profile is stored in an org's Durable Object KV. */
export const profileKey = (id: ProfileId): string => `profile:${id}`;

/**
 * githubProfileKey is where the ProfileId of a GitHub account is stored, keyed on the account ID and never the login.
 * It counts as github.com only: an account of another provider with the same number needs a key of its own (#250).
 */
export const githubProfileKey = (accountId: number): string => `github-profile:${accountId}`;

/** profileOfAccount returns the profile minted for a GitHub account here, or undefined when it never reached this board. */
export const profileOfAccount = (storage: VaultStorage, accountId: number): ProfileId | undefined =>
  storage.get<ProfileId>(githubProfileKey(accountId));

/** identityOfAccount is a GitHub account as the linked identity of its profile here, or undefined when it has none. */
export function identityOfAccount(storage: VaultStorage, userId: number): LinkedIdentityRef | undefined {
  const profile = profileOfAccount(storage, userId);
  return profile && githubIdentity(profile, userId);
}

/** identityToSave is identityOfAccount for a record being saved: a lookup that throws never costs the record (#250). */
export function identityToSave(accounts: VaultStorage | undefined, userId: number): LinkedIdentityRef | undefined {
  try {
    return accounts && identityOfAccount(accounts, userId);
  } catch {
    console.warn("wboard: a record is saved without its person's identity: the profile lookup failed");
    return undefined;
  }
}

/** PROFILE_PATH is where the Worker finds a profile in an org's PresenceObject. It is never routed from outside. */
export const PROFILE_PATH = "/internal/profile/";

/** handleProfile answers `GET /internal/profile/<GitHub account ID or profile ID>` with the Profile, or 404. */
export function handleProfile(request: Request, storage: VaultStorage): Response {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
  const key = decodeURIComponent(new URL(request.url).pathname.slice(PROFILE_PATH.length));
  const id = /^[0-9]{1,20}$/.test(key)
    ? profileOfAccount(storage, Number(key))
    : key.startsWith("prof_")
      ? key
      : undefined;
  const profile = id && storage.get<Profile>(profileKey(id as ProfileId));
  return profile ? Response.json(profile) : new Response(null, { status: 404 });
}

/** profileHas says whether a profile with this ID was minted here. */
export const profileHas = (storage: VaultStorage, id: string): boolean =>
  id.startsWith("prof_") && storage.get<Profile>(profileKey(id as ProfileId)) !== undefined;

/** profileName is the login a profile last linked, as a display label only. */
export const profileName = (storage: VaultStorage, id: string): string | undefined =>
  id.startsWith("prof_") ? storage.get<Profile>(profileKey(id as ProfileId))?.github.login : undefined;

/**
 * profileOfLogin returns the profile of the account last verified under a login here, or undefined when none was. An
 * account known here from before profiles has no profile yet, so it gets one now, keyed on its account ID.
 */
export function profileOfLogin(storage: VaultStorage, login: string): ProfileId | undefined {
  const userId = knownUserId(storage, login);
  return userId === undefined
    ? undefined
    : profileFor(storage, { login, userId }, Date.now, { refreshLogin: false }).id;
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
