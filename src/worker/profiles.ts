import type { Identity } from "@/presence/auth.ts";
import type { Profiles } from "@/worker/message-owners.ts";
import { profileFor, profileHas, profileName, profileOfAccount, profileOfLogin } from "@/worker/profile.ts";
import type { VaultStorage } from "@/worker/vault.ts";

/** kvProfiles is what the message API knows of people, read from an org's Durable Object KV. */
export const kvProfiles = (kv: VaultStorage): Profiles => ({
  of: (who: Identity) => profileFor(kv, who, Date.now, { refreshLogin: false }).id,
  login: (login) => profileOfLogin(kv, login),
  account: (userId) => profileOfAccount(kv, userId),
  has: (id) => profileHas(kv, id),
  name: (id) => profileName(kv, id),
});
