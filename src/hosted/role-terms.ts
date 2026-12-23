import { sha256Hex } from "@/core/log/hash.ts";
import { Said } from "@/core/scm/transient.ts";

/** ANOTHER_ROLE is why a click is refused when its terms were shown for another role, or for none. */
export const ANOTHER_ROLE = "these terms were shown for another role: reload the page";

const markOf = (role?: string) => (role ? `.${sha256Hex(role)}` : "");

/**
 * forRole is the terms hash a host card holds: the grant's own, marked with the role it was shown for, which the terms
 * do not name. A role-less hash is the grant's own.
 */
export const forRole = (hash: string, role?: string): string => hash + markOf(role);

/** grantHash is the grant's hash from a card's, which must have been shown for this role. */
export function grantHash(shown: string, role?: string): string {
  const hash = shown.slice(0, shown.length - markOf(role).length);
  if (forRole(hash, role) !== shown || hash.includes(".")) throw new Said(ANOTHER_ROLE);
  return hash;
}
