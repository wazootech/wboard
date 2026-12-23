import type { ReadEvent } from "@/core/log/types.ts";
import { verdictContentHash } from "@/core/verdict/hash.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { validateVerdict, type ValidationContext } from "@/core/verdict/validate.ts";
import type { SpendSql } from "@/worker/spend.ts";
import { referredVerdict } from "@/worker/verdict-refs.ts";
import type { VerdictEvents } from "@/worker/verdict-events.ts";
import { isFaithfulCarry } from "@/worker/verdict-carry-check.ts";
import { rebuildVerdicts } from "@/worker/verdict-rebuild.ts";
import {
  createVerdictTables,
  loadAllVerdicts,
  loadForWorkItem,
  loadLatest,
  loadSupersededBy,
  loadVerdict,
  recordedSeq,
  saveVerdict,
  sealSettled,
} from "@/worker/verdict-rows.ts";
import { Said } from "@/core/scm/transient.ts";

/**
 * VerdictStore is the org's verdict records in its PresenceObject. The `verdicts` table is a projection of the log and
 * insert-only: a carry or a correction is a new row that supersedes the old one, and no row changes. Every append and
 * its events commit in one transaction, so a refused event undoes the row.
 */
export class VerdictStore {
  constructor(
    private readonly sql: SpendSql,
    private readonly events: VerdictEvents,
  ) {
    createVerdictTables(sql);
  }

  /** forWorkItem returns a work item's verdicts, oldest first. */
  forWorkItem(workItem: string): VerdictRecord[] {
    return loadForWorkItem(this.sql, workItem);
  }

  /** get reads one verdict by ID. */
  get(id: string): VerdictRecord | undefined {
    return loadVerdict(this.sql, id);
  }

  /** latest is the verdict nothing supersedes, for a work item and pull request. */
  latest(workItem: string, pullRequest?: string): VerdictRecord | undefined {
    return loadLatest(this.sql, workItem, pullRequest ?? "");
  }

  /** supersededBy reads the verdict that replaced this one, if any. */
  supersededBy(id: string): VerdictRecord | undefined {
    return loadSupersededBy(this.sql, id);
  }

  /** provisional is derived, never stored: true when there is no checkpoint or its seal is not evidence_settled. */
  provisional(record: VerdictRecord): boolean {
    return record.checkpointId === null || !sealSettled(this.sql, record.checkpointId);
  }

  /** holds counts the checks that hold. A `not_checked` check never counts. */
  holds(record: VerdictRecord): number {
    return record.checks.filter((c) => c.status === "holds").length;
  }

  /**
   * append validates a record, then stores it and logs `verdict_recorded`; a record that supersedes another also logs
   * `verdict_superseded`. It refuses an unknown or already superseded `supersedes`, so each work item and pull
   * request has one chain.
   */
  append(given: VerdictRecord, context: ValidationContext): VerdictRecord {
    const refusal = validateVerdict(given, context);
    if (refusal) throw new Said(`verdict refused: ${refusal}`);
    if (given.org !== this.events.org()) throw new Said("verdict refused: its org is not the log's");
    if (given.id !== `vrd_${verdictContentHash(given)}`)
      throw new Said("verdict refused: its id is not vrd_ and its content hash");
    // The references are the store's to write, which changes the content hash and so the ID.
    const record = referredVerdict(this.sql, given);
    const hash = verdictContentHash(record);
    if (this.get(record.id)) throw new Said("verdict refused: its id is taken");
    const current = this.latest(record.workItem, record.pullRequest);
    if (current && record.supersedes !== current.id)
      throw new Said("verdict refused: the work item and pull request already have a verdict; supersede it");
    if (record.carry && record.carry.fromVerdict !== record.supersedes)
      throw new Said("verdict refused: a carry must come from the verdict it supersedes");
    const old = record.supersedes ? this.get(record.supersedes) : undefined;
    if (record.supersedes) {
      if (!old) throw new Said("verdict refused: it supersedes an unknown verdict");
      if (this.supersededBy(old.id)) throw new Said("verdict refused: that verdict is already superseded");
      if (old.workItem !== record.workItem || old.pullRequest !== record.pullRequest)
        throw new Said("verdict refused: it supersedes a verdict of another pull request");
      if (record.carry && !isFaithfulCarry(record, old))
        throw new Said("verdict refused: a carry must repeat the old verdict and name its own heads");
    }
    return this.events.atomically(() => {
      saveVerdict(this.sql, record, hash);
      this.events.recorded(record, hash);
      if (old) this.events.superseded(old, record, recordedSeq(this.sql, old.id));
      return record;
    });
  }

  /** rebuild recovers the current verdict of each work item from `verdict_*` events and the table alone. */
  rebuild(events: readonly ReadEvent[]): Record<string, VerdictRecord> {
    return rebuildVerdicts(events, loadAllVerdicts(this.sql));
  }
}
