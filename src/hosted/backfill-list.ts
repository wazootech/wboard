import type { Cutoff } from "@/core/scm/stored-names.ts";
import { seal, unseal } from "@/hosted/crypto.ts";

/** LIST_MS is how long a list a person was shown can be approved. */
export const LIST_MS = 3_600_000;

/** Shown is the list the server served: whose it is, the records it judged, its digest, and when it stops counting. */
export interface Shown {
  org: string;
  userId: number;
  cutoff: Cutoff;
  digest: string;
  until: number;
}

/**
 * issueList is the handle of a served list. The server keeps nothing: the handle holds the list, sealed with a key only
 * this Worker has, so it cannot be made or changed elsewhere, and it outlives a restart.
 */
export const issueList = (key: CryptoKey, shown: Omit<Shown, "until">, now: number): Promise<string> =>
  seal(key, { ...shown, until: now + LIST_MS });

/** openList is the list behind a handle, when this Worker made it for this person of this org and it has not expired. */
export async function openList(
  key: CryptoKey,
  handle: string,
  who: { org: string; userId: number; now: number },
): Promise<Shown | undefined> {
  const shown = (await unseal(key, handle)) as Shown | undefined;
  const theirs = shown?.org === who.org && shown.userId === who.userId && shown.until > who.now;
  return theirs ? shown : undefined;
}
