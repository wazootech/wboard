import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { type Canonical, canonicalize } from "@/core/log/canonical.ts";
import { PROFILE } from "@/core/log/values.ts";
import type { SealWaiver } from "@/core/verdict/gate.ts";

const TEXT = new TextEncoder();

/** WAIVER_LABEL separates the waiver key from the delegation key and every other key derived from SESSION_SECRET. */
export const WAIVER_LABEL = "wboard-waiver";

/** MAX_WAIVER_MS is the longest a waiver may last from the time it is signed: 7 days. */
export const MAX_WAIVER_MS = 7 * 24 * 60 * 60 * 1000;

/** MAX_WHY caps a waiver's reason, which is visible as event metadata. */
export const MAX_WHY = 200;

/** ReasonCategory is why evidence could not be settled. */
export type ReasonCategory = "capture_unavailable" | "verified_out_of_band" | "other";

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
  /** supersedes is the sequence of the settlement event it overrides; 0 when there is none. */
  supersedes: number;
  /** waivedBy is the person's profile, `prof_<uuid>`. */
  waivedBy: string;
  reasonCategory: ReasonCategory;
  why: string;
  signedAt: number;
  /** expiresAt is in ms, at most MAX_WAIVER_MS after signedAt. */
  expiresAt: number;
  signature: string;
}

/** UnsignedWaiver is a waiver before its signature. */
export type UnsignedWaiver = Omit<SettlementWaiver, "signature">;

/** waiverKey derives the waiver signing key from SESSION_SECRET. It cannot sign a delegation, nor the reverse. */
export function waiverKey(secret: string): Uint8Array {
  return hmac(sha256, TEXT.encode(secret), TEXT.encode(WAIVER_LABEL));
}

/** signWaiver signs every field of a waiver, in canonical form. */
export function signWaiver(key: Uint8Array, waiver: UnsignedWaiver): SettlementWaiver {
  const body = canonicalize(JSON.parse(JSON.stringify(waiver)) as Canonical);
  return { ...waiver, signature: bytesToHex(hmac(sha256, key, TEXT.encode(body))) };
}

/** sameText compares two strings in time that depends only on their length. */
function sameText(a: unknown, b: string): boolean {
  if (typeof a !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** verifiedWaiver is true when the signature matches every other field. */
export function verifiedWaiver(key: Uint8Array, waiver: SettlementWaiver): boolean {
  const { signature, ...rest } = waiver;
  return sameText(signature, signWaiver(key, rest).signature);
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
  if (!PROFILE.test(waiver.waivedBy)) return "a waiver is signed by a person profile";
  if (!waiver.patchIdentity.startsWith("wbdiff-v1:sha256:")) return "a waiver binds to a live patch identity";
  if (waiver.scopes.length === 0) return "a waiver names the scopes it waives";
  if (waiver.why === "" || waiver.why.length > MAX_WHY) return `a waiver's why is 1 to ${MAX_WHY} characters`;
  if (!(waiver.expiresAt > now)) return "the waiver has already expired";
  if (waiver.expiresAt - waiver.signedAt > MAX_WAIVER_MS) return "a waiver lasts at most 7 days";
  return undefined;
}

/** toSealWaiver maps a verified waiver to the gate function's SealWaiver. It does not call the gate. */
export function toSealWaiver(waiver: SettlementWaiver): SealWaiver {
  return {
    repositories: waiver.scopes,
    patchIdentity: waiver.patchIdentity,
    reason: waiver.why,
    approver: waiver.waivedBy,
    expiresAt: waiver.expiresAt,
  };
}
