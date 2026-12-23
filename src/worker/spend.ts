import { identityOfAccount } from "@/worker/profile.ts";
import type { VaultStorage } from "@/worker/vault.ts";
import type { Inputs, Projected } from "@/core/log/inputs.ts";
import type { Placed } from "@/worker/placed.ts";
import { parseSpend, type SessionSpend, type TaskSpend } from "@/core/spend.ts";
import { spendParts } from "@/worker/card-spend.ts";
import { cursorOf } from "@/worker/cursor.ts";
import type { EventLog } from "@/worker/event-log.ts";
import { quietLog, type RunLog } from "@/worker/run-log.ts";

/** SPEND_PATH is where the Worker records and reads session spend in an org's PresenceObject. It is never routed from outside. */
export const SPEND_PATH = "/internal/spend/";

/** SpendSql is the part of a Durable Object's SQL storage the spend store uses. */
export interface SpendSql {
  exec(query: string, ...bindings: (string | number | null)[]): { toArray(): Record<string, unknown>[] };
}

// How far back the board looks for spend. Older sessions stay stored, for caps and later reports.
const BOARD_DAYS = 180;

/**
 * SpendStore keeps one row per session in the org's PresenceObject. Unlike a lease, spend outlives the session.
 * Columns hold what queries sum and filter; `detail` holds the rest of the record.
 */
export class SpendStore {
  constructor(
    private readonly sql: SpendSql,
    private readonly now: () => number = Date.now,
    private readonly log: RunLog = quietLog,
    /** accounts is the org's KV, which holds the profile of each account. Without it no row is stamped. */
    private readonly accounts?: VaultStorage,
  ) {
    sql.exec(`CREATE TABLE IF NOT EXISTS spend (
      session TEXT PRIMARY KEY, task TEXT NOT NULL, user_id INTEGER NOT NULL, payer TEXT NOT NULL,
      cents INTEGER NOT NULL, cap_cents INTEGER, started_at INTEGER NOT NULL, ended_at INTEGER, detail TEXT NOT NULL)`);
    sql.exec("CREATE INDEX IF NOT EXISTS spend_started ON spend (started_at)");
  }

  /** parts sums spend by name, and apart by the repository that spent it, so it can follow a rename (#250). */
  parts(sessions: SessionSpend[]) {
    return spendParts(this.sql, sessions);
  }

  /**
   * record saves a session's spend, replacing what was saved for it before. The first record with an end settles the
   * budget in the log, in the same transaction; readings while the session runs stay here only.
   */
  record(spend: SessionSpend): void {
    const { session, task, userId, payer, cents, capCents, startedAt, endedAt } = spend;
    const values = [session, task, userId, payer, cents, capCents ?? null, startedAt, endedAt ?? null];
    this.log.atomically(() => {
      const before = this.sql.exec("SELECT ended_at, detail FROM spend WHERE session = ?", session).toArray()[0];
      // Only a new row is stamped. One already stored keeps what it has, so an old row never gains an identity (#250).
      const identity = before
        ? (JSON.parse(String(before.detail)) as SessionSpend).identity
        : this.accounts && identityOfAccount(this.accounts, userId);
      this.sql.exec(
        `INSERT OR REPLACE INTO spend (session, task, user_id, payer, cents, cap_cents, started_at, ended_at, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ...values,
        JSON.stringify({ ...spend, ...(identity && { identity }) }),
      );
      if (endedAt !== undefined && before?.ended_at == null) this.log.settled(spend);
    });
  }

  /** recent returns the sessions started in the last BOARD_DAYS days. */
  recent(): SessionSpend[] {
    const since = this.now() - BOARD_DAYS * 86_400_000;
    const rows = this.sql.exec("SELECT detail FROM spend WHERE started_at >= ?", since).toArray();
    return rows.map((row) => JSON.parse(String(row.detail)) as SessionSpend);
  }
}

/** openSpend opens the org's spend store on its Durable Object storage, which stamps each new row. */
export const openSpend = ({ sql, kv }: { sql: SpendSql; kv: VaultStorage }, log: RunLog): SpendStore =>
  new SpendStore(sql, Date.now, log, kv);

/**
 * handleSpend answers `/internal/spend/sessions`: PUT records one session's spend, and GET returns the recent spend
 * per task, as `Projected<Record<string, TaskSpend>>`.
 */
export async function handleSpend(request: Request, store: SpendStore, log?: EventLog): Promise<Response> {
  const path = new URL(request.url).pathname.slice(SPEND_PATH.length);
  if (path !== "sessions") return Response.json({ error: "not found" }, { status: 404 });
  if (request.method === "GET") {
    const recent = store.recent();
    const unknown = recent.filter((spend) => spend.unknown).length;
    const knownCents = recent.reduce((sum, spend) => sum + (spend.unknown ? 0 : spend.cents), 0);
    const inputs: Inputs = { spend: { sessions: recent.length, unknown, knownCents } };
    const body: Projected<Record<string, TaskSpend>> & Placed<TaskSpend> = {
      cursor: cursorOf(log),
      inputs,
      ...store.parts(recent),
    };
    return Response.json(body);
  }
  if (request.method !== "PUT") return new Response("Method not allowed", { status: 405 });
  const spend = parseSpend(await request.json().catch(() => null));
  if (!spend) return Response.json({ error: "bad spend record" }, { status: 400 });
  store.record(spend);
  return new Response(null, { status: 204 });
}
