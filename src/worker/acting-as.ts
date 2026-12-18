import type { Identify, Identity } from "@/presence/auth.ts";
import { adoptOnce } from "@/worker/message-adopt.ts";
import { rememberUser } from "@/worker/known-users.ts";
import type { MessageStore } from "@/worker/messages.ts";
import { profileFor } from "@/worker/profile.ts";
import type { VaultStorage } from "@/worker/vault.ts";

/**
 * actingAs makes an Identify that vouches for a session's pilot without a token. The pilot is the login at the
 * session's start, so it may be older than the stored one; only a verified token refreshes the login.
 */
export const actingAs =
  (kv: VaultStorage, store: () => MessageStore) =>
  (who: Identity): Identify =>
  async () => {
    rememberUser(kv, who);
    adoptOnce(kv, store(), profileFor(kv, who, Date.now, { refreshLogin: false }));
    return who;
  };
