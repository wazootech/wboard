import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { type ReasonCategory, sameText, signFields } from "@/core/seal/waiver.ts";

const TEXT = new TextEncoder();

/** REVOCATION_LABEL separates the revocation key, so a waiver's signature never passes as its withdrawal. */
export const REVOCATION_LABEL = "wboard-waiver-revocation";

/** WaiverRevocation is a signed record that withdraws one waiver. It supersedes the waiver and never edits it. */
export interface WaiverRevocation {
  /** id is `revocation_<uuid>`. */
  id: string;
  org: string;
  runId: string;
  waiverId: string;
  /** withdrawnBy is the person's profile, `prof_<uuid>`. */
  withdrawnBy: string;
  signedAt: number;
  signature: string;
}

/** WaiverView is a run's current waiver as a card shows it. It holds no reason text. */
export interface WaiverView {
  id: string;
  /** signer is the profile that signed, and signerLogin its GitHub login, when the board knows it. */
  signer: string;
  signerLogin?: string;
  reasonCategory: ReasonCategory;
  expiresAt: number;
  /** headSha is the head it was signed at, for display: the waiver binds to the patch. */
  headSha: string;
  /** ownRun is true when the signer started the run: "waived by the person who started it". */
  ownRun: boolean;
  /** replaced is true when the run's evidence was captured again, so the waiver covers no current seal. */
  replaced?: true;
  /** withdrawn is true once the waiver no longer counts because a withdrawal is stored for it. */
  withdrawn: boolean;
  /** unverified is true when that stored withdrawal does not verify: the waiver still does not count. */
  unverified?: true;
}

/** revocationKey derives the revocation signing key from SESSION_SECRET. */
export function revocationKey(secret: string): Uint8Array {
  return hmac(sha256, TEXT.encode(secret), TEXT.encode(REVOCATION_LABEL));
}

/** signRevocation signs every field of a revocation. */
export function signRevocation(key: Uint8Array, body: Omit<WaiverRevocation, "signature">): WaiverRevocation {
  return { ...body, signature: signFields(key, body) };
}

/**
 * verifiedRevocation is true when the signature matches and the record names this org, run and waiver. A record that
 * has no canonical form is false, never a throw.
 */
export function verifiedRevocation(
  key: Uint8Array,
  revocation: WaiverRevocation,
  of: { org: string; runId: string; id: string },
): boolean {
  const { signature, ...body } = revocation;
  if (body.org !== of.org || body.runId !== of.runId || body.waiverId !== of.id) return false;
  try {
    return sameText(signature, signFields(key, body));
  } catch {
    return false;
  }
}
