import { MAX_WAIVER_MS, type ReasonCategory, type UnsignedWaiver } from "@/core/seal/waiver.ts";
import { profileHas, profileOfAccount } from "@/worker/profile.ts";
import { SEALS_PATH } from "@/worker/seal-route.ts";
import type { VaultStorage } from "@/worker/vault.ts";
import type { WaiverStore } from "@/worker/waiver-store.ts";

/** WaiverRequest is what the Worker asks the object to sign, after it has authenticated and checked the person. */
export interface WaiverRequest {
  /** userId is the signed-in person's GitHub account; the object, never the caller, names their profile. */
  userId: number;
  sealId: string | null;
  patchIdentity: string;
  headSha: string;
  scopes: string[];
  reasonCategory: ReasonCategory;
  why: string;
}

/** isWaiverSignPath is true for `/internal/seals/<run>/waiver`, which only the Worker reaches. */
export const isWaiverSignPath = (path: string): boolean => path.startsWith(SEALS_PATH) && path.endsWith("/waiver");

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * handleWaiverSign answers `POST /internal/seals/<run>/waiver`: it builds the waiver with a server-made id, salt and
 * times, for the person's own profile, signs it and records it. A refusal is a 409 with its reason.
 */
export async function handleWaiverSign(request: Request, store: WaiverStore, kv: VaultStorage): Promise<Response> {
  if (request.method !== "POST") return Response.json({ error: "method not allowed" }, { status: 405 });
  try {
    const path = new URL(request.url).pathname;
    const runId = decodeURIComponent(path.slice(SEALS_PATH.length, -"/waiver".length));
    const asked = (await request.json()) as WaiverRequest;
    const person = profileOfAccount(kv, asked.userId);
    if (!person || !profileHas(kv, person)) throw new Error("waiver refused: no person profile signs it");
    const now = Date.now();
    const waiver: Omit<UnsignedWaiver, "org" | "supersedes"> = {
      id: `waiver_${crypto.randomUUID()}`,
      runId,
      sealId: asked.sealId,
      patchIdentity: asked.patchIdentity,
      headSha: asked.headSha,
      scopes: asked.scopes,
      waivedBy: person,
      reasonCategory: asked.reasonCategory,
      why: asked.why,
      whySalt: hex(crypto.getRandomValues(new Uint8Array(16))),
      signedAt: now,
      expiresAt: now + MAX_WAIVER_MS,
    };
    return Response.json(store.sign(waiver, asked.userId));
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 409 });
  }
}
