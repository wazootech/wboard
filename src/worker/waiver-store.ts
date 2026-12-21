import { type SettlementWaiver, verifiedWaiver, waiverKey, waiverProblem } from "@/core/seal/waiver.ts";
import { createRunTables, readRuns } from "@/worker/run-tables.ts";
import type { SpendSql } from "@/worker/spend.ts";
import type { WaiverEvents } from "@/worker/waiver-events.ts";
import { createWaiverTables, isSettlementOf, loadWaivers, saveWaiver, sealOfRun } from "@/worker/waiver-rows.ts";

/**
 * WaiverStore is the org's signed settlement waivers in its PresenceObject. The `seal_waivers` table is insert-only. A
 * waiver supersedes a settlement and never edits it. With no secret the store refuses to record and verifies nothing.
 */
export class WaiverStore {
  private readonly key: Uint8Array | null;

  constructor(
    private readonly sql: SpendSql,
    private readonly events: WaiverEvents,
    secret = "",
    private readonly now: () => number = Date.now,
  ) {
    this.key = secret === "" ? null : waiverKey(secret);
    createRunTables(sql);
    createWaiverTables(sql);
  }

  /** forRun returns the run's waivers, oldest first, verified or not. */
  forRun(runId: string): SettlementWaiver[] {
    return loadWaivers(this.sql, runId);
  }

  /** verifiedForRun returns only the waivers whose signature verifies. The gate reads these. */
  verifiedForRun(runId: string): SettlementWaiver[] {
    const key = this.key;
    return key ? this.forRun(runId).filter((w) => verifiedWaiver(key, w)) : [];
  }

  /** record verifies a waiver's signature, stores it and logs it in one transaction; a refusal throws. */
  record(waiver: SettlementWaiver): SettlementWaiver {
    if (!this.key) throw new Error("waiver refused: no signing key");
    if (!verifiedWaiver(this.key, waiver)) throw new Error("waiver refused: its signature does not verify");
    const problem = waiverProblem(waiver, this.now());
    if (problem) throw new Error(`waiver refused: ${problem}`);
    if (waiver.org !== this.events.org()) throw new Error("waiver refused: its org is not the log's");
    const run = readRuns(this.sql, "id = ?", [waiver.runId])[0];
    if (!run) throw new Error(`waiver refused: no run ${waiver.runId}`);
    if (waiver.supersedes > 0 && !isSettlementOf(this.sql, waiver.supersedes, waiver.runId))
      throw new Error("waiver refused: it supersedes no settlement of this run");
    if (waiver.sealId !== null && !sealOfRun(this.sql, waiver.sealId, waiver.runId))
      throw new Error("waiver refused: its seal is not this run's");
    return this.events.atomically(() => {
      saveWaiver(this.sql, waiver);
      this.events.recorded(waiver, run.task, run.delegation ?? null);
      return waiver;
    });
  }
}
