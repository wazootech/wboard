import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { type Canonical, canonicalize } from "@/core/log/canonical.ts";
import { sha256Hex } from "@/core/log/hash.ts";
import type { Delegation, DelegationTerms } from "@/core/delegation/types.ts";

const TEXT = new TextEncoder();

/** SIGNING_LABEL separates the delegation key from every other key derived from SESSION_SECRET. */
export const SIGNING_LABEL = "wboard-delegation";

/** signingKey derives the delegation signing key from SESSION_SECRET. It is synchronous, so a check stays in one request. */
export function signingKey(secret: string): Uint8Array {
  return hmac(sha256, TEXT.encode(secret), TEXT.encode(SIGNING_LABEL));
}

/** termsHash hashes granted terms in canonical form: what the person saw before the click. */
export function termsHash(terms: DelegationTerms): string {
  return sha256Hex(canonicalize(JSON.parse(JSON.stringify(terms)) as Canonical));
}

/** signatureOf is the HMAC over org, id, delegator, and termsHash. */
export function signatureOf(key: Uint8Array, d: Pick<Delegation, "org" | "id" | "delegator" | "termsHash">): string {
  const body = canonicalize({ org: d.org, id: d.id, delegator: d.delegator, termsHash: d.termsHash });
  return bytesToHex(hmac(sha256, key, TEXT.encode(body)));
}

/** verified is true when the delegation's hash matches its granted terms and its signature matches its hash. */
export function verified(key: Uint8Array, d: Delegation): boolean {
  return d.termsHash === termsHash(d.granted) && sameText(d.signature, signatureOf(key, d));
}

/** sameText compares two strings in time that depends only on their length. */
function sameText(a: string, b: string): boolean {
  if (typeof a !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
