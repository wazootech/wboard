import { applyNarrowing } from "@/core/delegation/narrow.ts";
import { verified } from "@/core/delegation/sign.ts";
import type { Delegation, DelegationId, DelegationStatus, Narrowing } from "@/core/delegation/types.ts";

/** Parked is a delegation's park record: which limit bound and what a person must decide. */
type Parked = NonNullable<Delegation["parked"]>;
import { DelegationEvents } from "@/worker/delegation-events.ts";
import type { SpendSql } from "@/worker/spend.ts";

const OPEN: DelegationStatus[] = ["granted", "parked"];

/**
 * DelegationStore is the org's delegations in its PresenceObject. Columns hold what queries filter on; `detail` holds
 * the whole record. Every change and its event commit in one transaction, so a refused append undoes the change. A
 * delegation's signature is checked on every read that guards a run, and expiry is derived from `expiresAt` at every
 * check, so it fails closed with no clock to trust beyond the object's own.
 */
export class DelegationStore {
  constructor(
    private readonly sql: SpendSql,
    private readonly events: DelegationEvents,
    private readonly key: Uint8Array,
    private readonly now: () => number = Date.now,
  ) {
    sql.exec(`CREATE TABLE IF NOT EXISTS delegations (
      id TEXT PRIMARY KEY, work_item TEXT NOT NULL, status TEXT NOT NULL, delegator TEXT NOT NULL,
      supersedes TEXT, superseded_by TEXT, expires_at INTEGER NOT NULL, granted_at INTEGER,
      intent_key TEXT UNIQUE, detail TEXT NOT NULL)`);
    sql.exec("CREATE INDEX IF NOT EXISTS delegations_task ON delegations (work_item, status)");
    sql.exec("CREATE INDEX IF NOT EXISTS delegations_supersedes ON delegations (supersedes)");
  }

  private save(d: Delegation, insert = false): void {
    const t = d.effective;
    const values = [d.status, d.supersedes ?? null, d.supersededBy ?? null, t.expiresAt.value, d.grantedAt ?? null];
    if (insert)
      this.sql.exec(
        `INSERT INTO delegations (status, supersedes, superseded_by, expires_at, granted_at, id, work_item, delegator, intent_key, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ...values,
        d.id,
        d.granted.workItem,
        d.delegator,
        d.intentKey,
        JSON.stringify(d),
      );
    else
      this.sql.exec(
        "UPDATE delegations SET status = ?, supersedes = ?, superseded_by = ?, expires_at = ?, granted_at = ?, detail = ? WHERE id = ?",
        ...values,
        JSON.stringify(d),
        d.id,
      );
  }

  /** peek reads a delegation as stored, without the expiry check. */
  peek(id: string): Delegation | undefined {
    const row = this.sql.exec("SELECT detail FROM delegations WHERE id = ?", id).toArray()[0];
    return row ? (JSON.parse(String(row.detail)) as Delegation) : undefined;
  }

  /** get reads a delegation, first expiring it if its time has come (once, with its event). */
  get(id: string): Delegation | undefined {
    const d = this.peek(id);
    if (!d || !OPEN.includes(d.status) || this.now() < d.effective.expiresAt.value) return d;
    return this.events.atomically(() => {
      const next = { ...d, status: "expired" as const };
      this.save(next);
      this.events.expired(next, this.now());
      return next;
    });
  }

  /** forTask lists a work item's delegations, oldest first. */
  forTask(workItem: string): Delegation[] {
    const rows = this.sql.exec("SELECT id FROM delegations WHERE work_item = ? ORDER BY rowid", workItem).toArray();
    return rows.map((row) => this.get(String(row.id))).filter((d): d is Delegation => d !== undefined);
  }

  private mustGet(id: string): Delegation {
    const d = this.get(id);
    if (!d) throw new Error(`no delegation ${id}`);
    return d;
  }

  private check(d: Delegation): void {
    if (!verified(this.key, d)) throw new Error("the delegation's signature does not match its terms");
  }

  /** draft stores an inert delegation a person has yet to confirm. It holds no spend and no run. */
  draft(d: Delegation): Delegation {
    this.check(d);
    const next: Delegation = { ...d, status: "draft", draftedAt: this.now() };
    this.events.atomically(() => {
      this.save(next, true);
      this.events.drafted(next, this.now());
    });
    return next;
  }

  /**
   * grant makes a delegation granted, and supersedes the one it names, in one transaction. A repeat of the same intent
   * returns the first delegation and logs nothing, so a double click grants once. A draft is confirmed, then granted.
   */
  grant(d: Delegation, by: string): Delegation {
    const prior = this.sql.exec("SELECT id FROM delegations WHERE intent_key = ?", d.intentKey).toArray()[0];
    const drafted = this.peek(d.id)?.status === "draft";
    if (prior && !drafted) return this.mustGet(String(prior.id));
    this.check(d);
    const at = this.now();
    const next: Delegation = { ...d, status: "granted", grantedAt: at, grantedBy: by as Delegation["grantedBy"] };
    return this.events.atomically(() => {
      if (d.supersedes) this.replace(d.supersedes, next, by, at);
      if (drafted) {
        this.save(next);
        this.events.confirmed(next, by, at);
      } else this.save(next, true);
      this.events.granted(next, by, at);
      return next;
    });
  }

  private replace(oldId: string, next: Delegation, by: string, at: number): void {
    const old = this.mustGet(oldId);
    if (!OPEN.includes(old.status)) throw new Error(`a ${old.status} delegation cannot be superseded`);
    const done: Delegation = { ...old, status: "superseded", supersededBy: next.id };
    this.save(done);
    this.events.superseded(done, next.id, at, by);
  }

  /** narrow reduces an effective term in place, refusing a widening. A parked delegation returns to granted. */
  narrow(id: string, change: Pick<Narrowing, "term" | "to" | "by">): Delegation {
    const d = this.mustGet(id);
    if (!OPEN.includes(d.status)) throw new Error(`a ${d.status} delegation cannot be narrowed`);
    const at = this.now();
    const result = applyNarrowing(d.effective, change.term, change.to);
    if (!result.ok) throw new Error(`${change.term} cannot widen: ${result.reason}`);
    const next: Delegation = { ...d, effective: result.terms, status: "granted" };
    delete next.parked;
    return this.events.atomically(() => {
      this.save(next);
      this.events.narrowed(next, { ...change, at });
      return next;
    });
  }

  /** park refuses new runs until a person decides, naming which limit bound. A live run is left to end. */
  park(id: string, binding: Parked["binding"], decision: Parked["decision"] = "narrow"): Delegation {
    const d = this.mustGet(id);
    if (d.status !== "granted") throw new Error(`a ${d.status} delegation cannot be parked`);
    const next: Delegation = { ...d, status: "parked", parked: { at: this.now(), binding, decision } };
    return this.events.atomically(() => {
      this.save(next);
      this.events.parked(next, this.now());
      return next;
    });
  }

  /** retract ends a draft, granted, or parked delegation; history stays readable. Who may is the route's decision. */
  retract(id: string, by: string, reason: string): Delegation {
    const d = this.mustGet(id);
    if (d.status !== "draft" && !OPEN.includes(d.status))
      throw new Error(`a ${d.status} delegation cannot be retracted`);
    const at = this.now();
    const next: Delegation = {
      ...d,
      status: "retracted",
      retracted: { at, by: by as Delegation["delegator"], reason },
    };
    return this.events.atomically(() => {
      this.save(next);
      this.events.retracted(next, reason);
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
    const due = this.sql
      .exec("SELECT id FROM delegations WHERE status IN ('granted', 'parked') AND expires_at <= ?", this.now())
      .toArray();
    for (const row of due) this.get(String(row.id));
  }
}
