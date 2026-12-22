import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { type Canonical, canonicalize } from "@/core/log/canonical.ts";
import { PROFILE } from "@/core/log/values.ts";
import { recordScopesProblem } from "@/core/scm/record-ref.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import type { SealWaiver } from "@/core/verdict/gate.ts";

const TEXT = new TextEncoder();

/** WAIVER_LABEL separates the waiver key from the delegation key and every other key derived from SESSION_SECRET. */
export const WAIVER_LABEL = "wboard-waiver";

/** MAX_WAIVER_MS is the longest a waiver may last from the time it is signed: 7 days. */
export const MAX_WAIVER_MS = 7 * 24 * 60 * 60 * 1000;

/** MAX_WHY caps a waiver's reason, which is visible as event metadata. */
export const MAX_WHY = 200;

/** REASON_CATEGORIES is the only reasons a waiver may give; the category is logged and never redacted. */
export const REASON_CATEGORIES = ["capture_unavailable", "verified_out_of_band", "other"] as const;

/** ReasonCategory is why evidence could not be settled. */
export type ReasonCategory = (typeof REASON_CATEGORIES)[number];

/** WAIVER_ID is the shape of a waiver's id: `waiver_<uuid>`. */
export const WAIVER_ID = /^waiver_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** CLOCK_SKEW_MS is how far ahead of the server's clock a waiver's signedAt may be. */
export const CLOCK_SKEW_MS = 60_000;

/** SettlementWaiver is a person's signed excuse for unsettled evidence on one exact patch. It supersedes, never edits. */
export interface SettlementWaiver {
  /** id is `waiver_<uuid>`. */
  id: string;
  org: string;
  runId: string;
  /** sealId is null when no seal exists: a legacy run, or capture never produced one. */
  sealId: string | null;
  /** patchIdentity is the live diff hash read when the waiver was made: `wbdiff-v1:sha256:<hex>`. */
  patchIdentity: string;
  /** headSha is for display only. */
  headSha: string;
  /** scopes are the repositories waived; they must name every unsettled one. */
  scopes: string[];
  /** scopeRefs is `scopes` by reference (#250), in the same order. Signed only when present. */
  scopeRefs?: RepoRef[];
  /** supersedes is the sequence of the settlement event it overrides; 0 when there is none. */
  supersedes: number;
  /** waivedBy is the person's profile, `prof_<uuid>`. */
  waivedBy: string;
  reasonCategory: ReasonCategory;
  signedAt: number;
  /** expiresAt is in ms, at most MAX_WAIVER_MS after signedAt. */
  expiresAt: number;
  /** whyDigest is the hex sha256 of `whySalt`, a newline and `why`. The signature covers it, never the text. */
  whyDigest: string;
  signature: string;
  /** why is the reason text. It is sensitive: only the event's sensitive fields keep it, never the row. */
  why?: string;
  /** whySalt is random per waiver and is deleted with `why`, so a redacted digest cannot be guessed back. */
  whySalt?: string;
}

/** UnsignedWaiver is a waiver before it is signed: the reason text and its salt, and no digest. */
export type UnsignedWaiver = Omit<SettlementWaiver, "signature" | "whyDigest" | "why" | "whySalt"> & {
  why: string;
  whySalt: string;
};

/** StoredWaiver is a waiver as the insert-only row keeps it: no reason text and no salt. */
export type StoredWaiver = Omit<SettlementWaiver, "why" | "whySalt">;

/** digestWhy is the salted digest of a waiver's reason text. */
export function digestWhy(why: string, salt: string): string {
  return bytesToHex(sha256(TEXT.encode(`${salt}\n${why}`)));
}

/** withoutWhy drops the reason text and its salt from a waiver. */
export function withoutWhy(waiver: SettlementWaiver): StoredWaiver {
  const { why: _why, whySalt: _salt, ...rest } = waiver;
  return rest;
}

/** waiverKey derives the waiver signing key from SESSION_SECRET. It cannot sign a delegation, nor the reverse. */
export function waiverKey(secret: string): Uint8Array {
  return hmac(sha256, TEXT.encode(secret), TEXT.encode(WAIVER_LABEL));
}

/** signWaiver signs every field of a waiver, in canonical form. */
export function signWaiver(key: Uint8Array, waiver: UnsignedWaiver): SettlementWaiver {
  const { why, whySalt, ...rest } = waiver;
  const stored = { ...rest, whyDigest: digestWhy(why, whySalt) };
  return { ...stored, why, whySalt, signature: signFields(key, stored) };
}

/** signFields is the HMAC of a record's canonical form. A waiver's holds the digest of its reason and not the text. */
export function signFields(key: Uint8Array, body: object): string {
  const text = canonicalize(JSON.parse(JSON.stringify(body)) as Canonical);
  return bytesToHex(hmac(sha256, key, TEXT.encode(text)));
}

/** sameText compares two strings in time that depends only on their length. */
export function sameText(a: unknown, b: string): boolean {
  if (typeof a !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** verifiedWaiver is true when the signature matches every other field. A damaged record is false, never a throw. */
export function verifiedWaiver(key: Uint8Array, waiver: SettlementWaiver): boolean {
  try {
    const { signature, why, whySalt, ...rest } = waiver;
    if (why !== undefined && (typeof whySalt !== "string" || !sameText(rest.whyDigest, digestWhy(why, whySalt))))
      return false;
    return sameText(signature, signFields(key, rest));
  } catch {
    return false;
  }
}

/** WaiverTarget is what a waiver must cover: the seal, the unsettled scopes and the live patch. */
export interface WaiverTarget {
  sealId: string | null;
  unsettled: string[];
  patchIdentity: string | null;
}

/**
 * waiverCovers is true when the waiver is by a person profile, has not expired at `now`, binds to the live patch and
 * the seal, and names every unsettled scope. The caller checks the signature with verifiedWaiver first.
 */
export function waiverCovers(waiver: SettlementWaiver, target: WaiverTarget, now: number): boolean {
  if (!PROFILE.test(waiver.waivedBy) || !(waiver.expiresAt > now)) return false;
  if (target.patchIdentity === null || waiver.patchIdentity !== target.patchIdentity) return false;
  if (waiver.sealId !== target.sealId) return false;
  return target.unsettled.every((name) => waiver.scopes.includes(name));
}

/** waiverProblem says why a waiver may not be recorded, or undefined. */
export function waiverProblem(waiver: SettlementWaiver, now: number): string | undefined {
  if (!WAIVER_ID.test(waiver.id)) return "a waiver id is waiver_<uuid>";
  if (!(REASON_CATEGORIES as readonly string[]).includes(waiver.reasonCategory))
    return `a waiver's reason category is one of ${REASON_CATEGORIES.join(", ")}`;
  if (!Number.isSafeInteger(waiver.signedAt) || !Number.isSafeInteger(waiver.expiresAt))
    return "a waiver's times are whole milliseconds";
  if (waiver.signedAt > now + CLOCK_SKEW_MS) return "a waiver cannot be signed in the future";
  if (!PROFILE.test(waiver.waivedBy)) return "a waiver is signed by a person profile";
  if (!Number.isSafeInteger(waiver.supersedes) || waiver.supersedes < 0)
    return "a waiver supersedes a whole event sequence, or 0";
  if (!waiver.patchIdentity.startsWith("wbdiff-v1:sha256:")) return "a waiver binds to a live patch identity";
  if (waiver.scopes.length === 0) return "a waiver names the scopes it waives";
  const refs = waiver.scopeRefs === undefined ? undefined : recordScopesProblem(waiver.scopeRefs, waiver.scopes);
  if (refs) return refs;
  if (typeof waiver.whySalt !== "string" || waiver.whySalt.length < 16) return "a waiver carries a salt for its why";
  const why = waiver.why ?? "";
  if (why === "" || why.length > MAX_WHY) return `a waiver's why is 1 to ${MAX_WHY} characters`;
  if (!(waiver.expiresAt > now)) return "the waiver has already expired";
  if (waiver.expiresAt - waiver.signedAt > MAX_WAIVER_MS) return "a waiver lasts at most 7 days";
  return undefined;
}

/** toSealWaiver maps a verified waiver to the gate function's SealWaiver. It does not call the gate. */
export function toSealWaiver(waiver: SettlementWaiver): SealWaiver {
  return {
    repositories: waiver.scopes,
    patchIdentity: waiver.patchIdentity,
    reason: waiver.why ?? `signed waiver ${waiver.id}`,
    approver: waiver.waivedBy,
    expiresAt: waiver.expiresAt,
  };
}
