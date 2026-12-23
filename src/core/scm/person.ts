import { GITHUB } from "@/core/scm/github.ts";
import type { LinkedIdentityRef, ProviderRef } from "@/core/scm/types.ts";

/** PersonAccount is the provider account a record names its person by. */
export interface PersonAccount {
  provider: ProviderRef;
  account: string;
}

/**
 * personOf returns the account a spend or run record names. A record without an identity was written when GitHub was the
 * only provider, so its `userId` is a github.com account and nothing else (#250).
 */
export function personOf(record: { userId: number; identity?: LinkedIdentityRef }): PersonAccount {
  const { provider, account } = record.identity ?? { provider: GITHUB, account: String(record.userId) };
  return { provider, account };
}

/** samePerson is true only for one account of one provider instance. Equal numbers at two providers are two people. */
export function samePerson(a: PersonAccount, b: PersonAccount): boolean {
  const { kind, instance } = a.provider;
  return kind === b.provider.kind && instance === b.provider.instance && a.account === b.account;
}

/**
 * startedRun says whether a signed-in GitHub account started a run: the one rule for a waiver and an override, so that a
 * preview and what is then signed or recorded never disagree (#250).
 */
export const startedRun = (run: { userId: number; identity?: LinkedIdentityRef }, userId: number): boolean =>
  samePerson(personOf(run), personOf({ userId }));
