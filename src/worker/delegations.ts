import { applyNarrowing } from "@/core/delegation/narrow.ts";
import { verified } from "@/core/delegation/sign.ts";
import {
  checkSingleOpen,
  fresh,
  NARROWABLE,
  narrowedCopy,
  OPEN,
  retractedCopy,
} from "@/core/delegation/transitions.ts";
import type { Delegation, DelegationId, Narrowing, Parked } from "@/core/delegation/types.ts";
import { checkLoggable, type DelegationEvents } from "@/worker/delegation-events.ts";
import { createDelegationTables, idsForWorkItem, loadDelegation, saveDelegation } from "@/worker/delegation-rows.ts";
import type { SpendSql } from "@/worker/spend.ts";

/**
 * DelegationStore is the org's delegations in its PresenceObject. Columns hold what queries filter on; `detail` holds
 * the whole record. Every change and its event commit in one transaction, so a refused append undoes the change. A
 * delegation's signature is checked on every read that guards a run, and expiry is derived from `expiresAt` at every
 * check, so it fails closed with no clock to trust beyond the object's own.
 */
export class DelegationStore {
  constructor(
    private readonly sql: SpendSql,
    /** events is public so a Start can grant and reserve in one transaction of its events (`events.atomically`). */
    readonly events: DelegationEvents,
    private readonly key: Uint8Array | null,
    private readonly now: () => number = Date.now,
  ) {
    createDelegationTables(sql);
  }

  /** get reads a delegation, first expiring it if its time has come (once, with its event). */
  get(id: string): Delegation | undefined {
    const d = loadDelegation(this.sql, id);
    if (!d || !OPEN.includes(d.status) || this.now() < d.effective.expiresAt.value) return d;
    return this.events.atomically(() => {
      const next = { ...d, status: "expired" as const };
      saveDelegation(this.sql, next);
      this.events.expired(next, this.now());
      return next;
    });
  }

  /** forTask lists a work item's delegations, oldest first. */
  forTask(workItem: string): Delegation[] {
    return idsForWorkItem(this.sql, workItem).map((id) => this.mustGet(id));
  }

  private mustGet(id: string): Delegation {
    const d = this.get(id);
    if (!d) throw new Error(`no delegation ${id}`);
    return d;
  }

  private check(d: Delegation): void {
    if (!this.key) throw new Error("delegations need SESSION_SECRET, which is not set");
    if (!verified(this.key, d)) throw new Error("the delegation's signature does not match its terms");
  }

  /** draft stores an inert delegation a person has yet to confirm. It holds no spend and no run. */
  draft(d: Delegation): Delegation {
    this.check(d);
    checkLoggable(d.granted.model.value);
    const at = this.now();
    const next: Delegation = { ...fresh(d), status: "draft", draftedAt: at };
    this.events.atomically(() => {
      saveDelegation(this.sql, next, true);
      this.events.drafted(next, at);
    });
    return next;
  }

  /**
   * grant makes a delegation granted, and supersedes the one it names, in one transaction. A repeat of the same intent
   * returns the first delegation and logs nothing, so a double click grants once. A draft is confirmed from its stored
   * row, which must carry the same terms hash the person saw, then granted.
   */
  grant(d: Delegation, by: string): Delegation {
    const stored = loadDelegation(this.sql, d.id);
    const drafted = stored?.status === "draft";
    const prior = this.sql.exec("SELECT id FROM delegations WHERE intent_key = ?", d.intentKey).toArray()[0];
    if (prior && !drafted) return this.mustGet(String(prior.id));
    if (drafted && d.termsHash !== stored.termsHash) throw new Error("the draft's terms are not the ones confirmed");
    const base = drafted ? stored : fresh(d);
    this.check(base);
    checkLoggable(base.granted.model.value);
    const at = this.now();
    const next: Delegation = { ...base, status: "granted", grantedAt: at, grantedBy: by as Delegation["grantedBy"] };
    return this.events.atomically(() => {
      if (next.supersedes) {
        this.replace(next.supersedes, next, by, at);
        // Work items the old code left with two open delegations close both.
        for (const extra of this.forTask(next.granted.workItem).filter((d) => OPEN.includes(d.status)))
          this.replace(extra.id, next, by, at);
      }
      checkSingleOpen(this.forTask(next.granted.workItem), next);
      if (drafted) {
        saveDelegation(this.sql, next);
        this.events.confirmed(next, by, at);
      } else saveDelegation(this.sql, next, true);
      this.events.granted(next, by, at);
      return next;
    });
  }

  private replace(oldId: string, next: Delegation, by: string, at: number): void {
    const old = this.mustGet(oldId);
    if (!OPEN.includes(old.status)) throw new Error(`a ${old.status} delegation cannot be superseded`);
    if (old.org !== next.org || old.granted.workItem !== next.granted.workItem)
      throw new Error("a delegation supersedes only one for the same work item");
    const done: Delegation = { ...old, status: "superseded", supersededBy: next.id };
    saveDelegation(this.sql, done);
    this.events.superseded(done, next.id, at, by);
  }

  /**
   * narrow reduces an effective term in place, refusing a widening. A narrowing leaves a parked delegation parked,
   * unless `clearsBinding` says it cleared the limit that bound (the spend slice decides that), which resumes it.
   */
  narrow(id: string, change: Pick<Narrowing, "term" | "to" | "by">, clearsBinding = false): Delegation {
    if (!NARROWABLE.includes(change.term)) throw new Error(`${String(change.term)} is not a term that narrows`);
    const d = this.mustGet(id);
    if (!OPEN.includes(d.status)) throw new Error(`a ${d.status} delegation cannot be narrowed`);
    const at = this.now();
    const result = applyNarrowing(d.effective, change.term, change.to);
    if (!result.ok) throw new Error(result.reason);
    const next = narrowedCopy(d, result.terms, clearsBinding);
    return this.events.atomically(() => {
      saveDelegation(this.sql, next);
      this.events.narrowed(next, { ...change, at }, d.status !== next.status);
      return next;
    });
  }

  /** park refuses new runs until a person decides, naming which limit bound. A live run is left to end. */
  park(id: string, binding: Parked["binding"], decision: Parked["decision"] = "narrow"): Delegation {
    const d = this.mustGet(id);
    if (d.status !== "granted") throw new Error(`a ${d.status} delegation cannot be parked`);
    const at = this.now();
    const next: Delegation = { ...d, status: "parked", parked: { at, binding, decision } };
    return this.events.atomically(() => {
      saveDelegation(this.sql, next);
      this.events.parked(next, at);
      return next;
    });
  }

  /** retract ends a draft, granted, or parked delegation; history stays readable. Who may is the route's decision. */
  retract(id: string, by: string, reason: string): Delegation {
    const d = this.mustGet(id);
    if (d.status !== "draft" && !OPEN.includes(d.status))
      throw new Error(`a ${d.status} delegation cannot be retracted`);
    const next = retractedCopy(d, by, reason, this.now());
    return this.events.atomically(() => {
      saveDelegation(this.sql, next);
      this.events.retracted(next, next.retracted?.reason ?? "");
      return next;
    });
  }

  /** guard returns a delegation that may take a new run, or throws. It refuses a bad signature and any state but granted. */
  guard(id: DelegationId): Delegation {
    const d = this.mustGet(id);
    this.check(d);
    if (d.status !== "granted") throw new Error(`a ${d.status} delegation takes no new runs`);
    return d;
  }

  /** sweep expires every open delegation whose time has come; the object's alarm calls it. */
  sweep(): void {
    const open = "SELECT id FROM delegations WHERE status IN ('granted', 'parked') AND expires_at <= ?";
    for (const row of this.sql.exec(open, this.now()).toArray()) this.get(String(row.id));
  }
}
