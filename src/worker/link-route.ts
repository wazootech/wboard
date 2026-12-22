import type { Approval } from "@/core/scm/link.ts";
import type { EventLog } from "@/worker/event-log.ts";
import { approveLinks, LinkConflict, storedLinks, withdrawLink } from "@/worker/link-store.ts";
import { profileFor } from "@/worker/profile.ts";
import type { SpendSql } from "@/worker/spend.ts";
import type { VaultStorage } from "@/worker/vault.ts";

/** LinkRequest is what the Worker asks of the links: an approval it has checked, or a withdrawal. */
export type LinkRequest = ({ op: "approve" } & Approval) | { op: "withdraw"; id: number; by: Approval["by"] };

/** handleLinks answers `/internal/repositories/links`: GET lists the links, POST approves or withdraws. */
export async function handleLinks(
  request: Request,
  sql: SpendSql,
  log: () => EventLog,
  kv: VaultStorage,
): Promise<Response> {
  // Opening the log makes its tables, so a read does not.
  if (request.method === "GET") return Response.json({ links: storedLinks(sql) });
  if (request.method !== "POST") return Response.json({ error: "method not allowed" }, { status: 405 });
  const asked = (await request.json()) as LinkRequest;
  const profile = profileFor(kv, asked.by, Date.now, { refreshLogin: false }).id;
  try {
    if (asked.op === "withdraw") {
      const withdrawn = withdrawLink(log(), asked.id, asked.by, profile);
      if (withdrawn === undefined) return Response.json({ error: "there is no such link" }, { status: 404 });
      return Response.json({ withdrawn, links: storedLinks(sql) });
    }
    const stored = approveLinks(log(), asked, profile);
    return Response.json({ stored, links: storedLinks(sql) });
  } catch (error) {
    if (!(error instanceof LinkConflict)) throw error;
    return Response.json({ error: error.message }, { status: 409 });
  }
}
