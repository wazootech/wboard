import { signRevocation, verifiedRevocation, type WaiverRevocation, type WaiverView } from "@/core/seal/revocation.ts";
import type { RunRecord } from "@/core/run.ts";
import type { SettlementWaiver } from "@/core/seal/waiver.ts";
import { sealAt } from "@/core/seal/gate-input.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import { profileName, profileOfAccount } from "@/worker/profile.ts";
import { loadRevocation, saveRevocation, waiverEventSeq } from "@/worker/revocation-rows.ts";
import type { SpendSql } from "@/worker/spend.ts";
import type { VaultStorage } from "@/worker/vault.ts";
import type { WaiverEvents } from "@/worker/waiver-events.ts";
import type { WaiverStore } from "@/worker/waiver-store.ts";
import { Said } from "@/core/scm/transient.ts";

/** Withdrawing is what recording a withdrawal needs: the store's SQL, events, revocation key and clock. */
export interface Withdrawing {
  sql: SpendSql;
  events: WaiverEvents;
  key: Uint8Array;
  now: number;
}

/**
 * withdrawWaiver records, signed, that a person withdrew a verified waiver, and logs it in the same transaction. A
 * second withdrawal returns the first. A stored one that does not verify is refused by name and never replaced.
 */
export function withdrawWaiver(
  deps: Withdrawing,
  waiver: SettlementWaiver,
  person: string,
  run: RunRecord,
): WaiverRevocation {
  const { sql, events, key } = deps;
  const held = loadRevocation(sql, waiver.id);
  if (held) {
    if (verifiedRevocation(key, held, waiver)) return held;
    throw new Said("withdrawal refused: a stored withdrawal does not verify; the waiver already does not count");
  }
  const revocation = signRevocation(key, {
    id: `revocation_${crypto.randomUUID()}`,
    org: events.org(),
    runId: waiver.runId,
    waiverId: waiver.id,
    withdrawnBy: person,
    signedAt: deps.now,
  });
  return events.atomically(() => {
    saveRevocation(sql, revocation);
    events.withdrawn(revocation, waiver, run, waiverEventSeq(sql, waiver.runId, waiver.id));
    return revocation;
  });
}

/**
 * waiverView is the run's current waiver for its card: the newest one that is neither withdrawn nor expired, else the
 * newest, so a withdrawal shows. A run with no verified waiver has none.
 */
export function waiverView(
  store: WaiverStore,
  kv: VaultStorage,
  run: RunRecord,
  seals: readonly CheckpointSeal[],
): WaiverView | undefined {
  const newest = store.signedForRun(run.id).reverse();
  const counted = new Set(store.verifiedForRun(run.id).map((w) => w.id));
  const waiver = newest.find((w) => counted.has(w.id) && w.expiresAt > Date.now()) ?? newest[0];
  if (!waiver) return undefined;
  const login = profileName(kv, waiver.waivedBy);
  const { id, waivedBy, reasonCategory, expiresAt, headSha } = waiver;
  const started = run.userId === undefined ? undefined : profileOfAccount(kv, run.userId);
  const replaced = (sealAt(seals, headSha)?.id ?? null) !== waiver.sealId;
  const state = store.withdrawalOf(waiver);
  return {
    id,
    signer: waivedBy,
    ...(login && { signerLogin: login }),
    reasonCategory,
    expiresAt,
    headSha,
    ownRun: started === waivedBy,
    ...(replaced && { replaced: true as const }),
    withdrawn: state !== "none",
    ...(state === "unverified" && { unverified: true as const }),
  };
}
