import type { SpendSql } from "@/worker/spend.ts";

/** CODES_PATH is where the Worker marks MCP authorization codes spent in an org's PresenceObject. Never routed from outside. */
export const CODES_PATH = "/internal/codes/";

/**
 * CodeStore remembers which authorization codes were redeemed, by digest, until each could no longer be redeemed
 * anyway. Codes are sealed rather than stored, so without it a code works as often as it is sent within its minute.
 */
export class CodeStore {
  constructor(
    private readonly sql: SpendSql,
    private readonly now: () => number = Date.now,
  ) {
    sql.exec("CREATE TABLE IF NOT EXISTS spent_codes (digest TEXT PRIMARY KEY, until INTEGER NOT NULL)");
  }

  /** spend marks a code spent and returns true, or returns false when it was spent before. */
  spend(digest: string, until: number): boolean {
    this.sql.exec("DELETE FROM spent_codes WHERE until < ?", this.now());
    const added = this.sql.exec(
      "INSERT INTO spent_codes (digest, until) VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING digest",
      digest,
      until,
    );
    return added.toArray().length === 1;
  }
}

/** handleCodes answers `PUT /internal/codes/<digest>?until=<ms>`: 204 the first time a code is spent, 409 after. */
export function handleCodes(request: Request, store: CodeStore): Response {
  const url = new URL(request.url);
  const digest = url.pathname.slice(CODES_PATH.length);
  const until = Number(url.searchParams.get("until"));
  if (request.method !== "PUT" || !/^[A-Za-z0-9_-]{43}$/.test(digest) || !Number.isFinite(until)) {
    return Response.json({ error: "bad request" }, { status: 400 });
  }
  return new Response(null, { status: store.spend(digest, until) ? 204 : 409 });
}
