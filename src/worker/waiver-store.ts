import { startedRun } from "@/core/scm/person.ts";
import { revocationKey, verifiedRevocation, type WaiverRevocation } from "@/core/seal/revocation.ts";
import {
  type SettlementWaiver,
  signWaiver,
  type UnsignedWaiver,
  verifiedWaiver,
  waiverKey,
  waiverProblem,
} from "@/core/seal/waiver.ts";
import { createRunTables, readRuns } from "@/worker/run-tables.ts";
import { createRevocationTable, loadRevocation, loggedWithdrawal } from "@/worker/revocation-rows.ts";
import { withdrawWaiver } from "@/worker/waiver-withdraw.ts";
import { changedSince } from "@/worker/waiver-current.ts";
import type { SpendSql } from "@/worker/spend.ts";
import { ownRefs, scopeRefsOf } from "@/worker/waiver-refs.ts";
import type { WaiverEvents } from "@/worker/waiver-events.ts";
import {
  createWaiverTables,
  isSettlementOf,
  lastSettlement,
  loadWaivers,
  recordedWhy,
  saveWaiver,
  sealOfRun,
} from "@/worker/waiver-rows.ts";
import { Said } from "@/core/scm/transient.ts";

/**
 * WaiverStore is the org's signed settlement waivers in its PresenceObject. The `seal_waivers` table is insert-only. A
 * waiver supersedes a settlement and never edits it, and a signed withdrawal supersedes a waiver the same way. With no
 * secret the store refuses to record and verifies nothing.
 */
export class WaiverStore {
  private readonly key: Uint8Array | null;
  private readonly revoking: Uint8Array | null;

  constructor(
    private readonly sql: SpendSql,
    private readonly events: WaiverEvents,
    secret = "",
    private readonly now: () => number = Date.now,
  ) {
    this.key = secret === "" ? null : waiverKey(secret);
    this.revoking = secret === "" ? null : revocationKey(secret);
    createRevocationTable(sql);
    createRunTables(sql);
    createWaiverTables(sql);
  }

  /** forRun returns the run's waivers, oldest first, verified or not. */
  forRun(runId: string): SettlementWaiver[] {
    return loadWaivers(this.sql, runId);
  }

  /** signedForRun returns the waivers whose signature verifies, withdrawn ones included. */
  signedForRun(runId: string): SettlementWaiver[] {
    const key = this.key;
    return key ? this.forRun(runId).filter((w) => verifiedWaiver(key, w)) : [];
  }

  /**
   * verifiedForRun returns the waivers that count: verified and not withdrawn. The gate reads these. Any stored
   * withdrawal, verified or not, stops a waiver counting: a damaged one must not revive it.
   */
  verifiedForRun(runId: string): SettlementWaiver[] {
    return this.signedForRun(runId).filter((w) => this.withdrawalOf(w) === "none");
  }

  /** withdrawalOf says how a waiver's stored withdrawal stands; an unverified one is logged, never ignored. */
  withdrawalOf(waiver: SettlementWaiver): "none" | "withdrawn" | "unverified" {
    const held = loadRevocation(this.sql, waiver.id);
    if (held && this.revoking && verifiedRevocation(this.revoking, held, waiver)) return "withdrawn";
    if (!held && !loggedWithdrawal(this.sql, waiver.runId, waiver.id)) return "none";
    console.error(`wboard: the withdrawal of ${waiver.id} does not verify; the waiver does not count`);
    return "unverified";
  }

  /** withdrawnOf lists the ids of a run's waivers that a withdrawal stops, sorted. */
  withdrawnOf(runId: string): string[] {
    const stopped = this.signedForRun(runId).filter((w) => this.withdrawalOf(w) !== "none");
    return stopped.map((w) => w.id).sort();
  }

  /** withdraw records that a person withdrew a run's waiver; the Worker has already checked that they may. */
  withdraw(runId: string, waiverId: string, person: string): WaiverRevocation {
    if (!this.revoking) throw new Said("withdrawal refused: no signing key");
    const waiver = this.signedForRun(runId).find((w) => w.id === waiverId);
    if (!waiver) throw new Said("withdrawal refused: the run has no such waiver");
    const run = readRuns(this.sql, "id = ?", [runId])[0];
    if (!run) throw new Said(`withdrawal refused: no run ${runId}`);
    const deps = { sql: this.sql, events: this.events, key: this.revoking, now: this.now() };
    return withdrawWaiver(deps, waiver, person, run);
  }

  /**
   * sign fills in the org and the settlement it supersedes, signs for account `userId`, and records the waiver. It
   * refuses one the run's stored evidence no longer matches. Where the signer already holds an unexpired waiver of the
   * same run, seal and patch, it answers that one if the category and reason match, and refuses if they do not.
   * `seen` is the withdrawn waivers the person's preview showed: a withdrawal since then refuses the signature.
   */
  sign(asked: Omit<UnsignedWaiver, "org" | "supersedes">, userId: number, seen: string[]): SettlementWaiver {
    if (!this.key) throw new Said("waiver refused: no signing key");
    const supersedes = lastSettlement(this.sql, asked.runId);
    const waiver = signWaiver(this.key, {
      ...asked,
      ...scopeRefsOf(this.sql, asked.runId, asked.scopes),
      org: this.events.org(),
      supersedes,
    });
    const current = () => {
      if (this.withdrawnOf(waiver.runId).some((id) => !seen.includes(id)))
        return "a waiver was withdrawn since the preview; read it again";
      const run = readRuns(this.sql, "id = ?", [waiver.runId])[0];
      return run ? changedSince(this.sql, run, waiver, this.now()) : `no run ${waiver.runId}`;
    };
    const held = this.verifiedForRun(waiver.runId).find(
      (w) =>
        w.sealId === waiver.sealId &&
        w.patchIdentity === waiver.patchIdentity &&
        w.waivedBy === waiver.waivedBy &&
        w.expiresAt > this.now() &&
        waiver.scopes.every((name) => w.scopes.includes(name)),
    );
    if (!held) return this.record(waiver, userId, current);
    const changed = current();
    if (changed) throw new Said(`waiver refused: ${changed}`);
    const why = recordedWhy(this.sql, held.runId, held.id);
    if (held.reasonCategory !== waiver.reasonCategory || why !== waiver.why) {
      const until = new Date(held.expiresAt).toISOString();
      throw new Said(`waiver refused: the evidence is already waived until ${until}; nothing new was signed`);
    }
    return held;
  }

  /** record verifies a waiver's signature, stores it and logs it in one transaction; a refusal throws. */
  record(waiver: SettlementWaiver, userId?: number, current?: () => string | undefined): SettlementWaiver {
    if (!this.key) throw new Said("waiver refused: no signing key");
    if (!verifiedWaiver(this.key, waiver)) throw new Said("waiver refused: its signature does not verify");
    const problem = waiverProblem(waiver, this.now());
    if (problem) throw new Said(`waiver refused: ${problem}`);
    if (waiver.org !== this.events.org()) throw new Said("waiver refused: its org is not the log's");
    const run = readRuns(this.sql, "id = ?", [waiver.runId])[0];
    if (!run) throw new Said(`waiver refused: no run ${waiver.runId}`);
    if (waiver.supersedes > 0 && !isSettlementOf(this.sql, waiver.supersedes, waiver.runId))
      throw new Said("waiver refused: it supersedes no settlement of this run");
    if (waiver.sealId !== null && !sealOfRun(this.sql, waiver.sealId, waiver.runId))
      throw new Said("waiver refused: its seal is not this run's");
    return this.events.atomically(() => {
      const changed = current?.();
      if (changed) throw new Said(`waiver refused: ${changed}`);
      const kept = ownRefs(this.sql, this.key!, waiver);
      saveWaiver(this.sql, kept);
      this.events.recorded(kept, run.task, run.delegation ?? null, userId !== undefined && startedRun(run, userId));
      return kept;
    });
  }
}
