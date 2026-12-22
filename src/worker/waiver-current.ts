import type { RunRecord } from "@/core/run.ts";
import { settlementFor, sealAt } from "@/core/seal/gate-input.ts";
import type { SettlementWaiver } from "@/core/seal/waiver.ts";
import { evidenceView } from "@/core/seal/view.ts";
import { loadSeals, sealsSince } from "@/worker/seal-rows.ts";
import type { SpendSql } from "@/worker/spend.ts";

const same = (a: readonly string[], b: readonly string[]) => [...a].sort().join() === [...b].sort().join();

/**
 * changedSince says why a waiver no longer matches the run's stored evidence, or undefined while it does. The object
 * calls it in the transaction of the write, so a seal that landed after the Worker's read refuses the signature.
 */
export function changedSince(sql: SpendSql, run: RunRecord, waiver: SettlementWaiver, now: number): string | undefined {
  const moved = "the run's evidence changed; read it again";
  const table = sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'seals'").toArray();
  const seals = table.length > 0 ? loadSeals(sql, run.id) : [];
  const seal = sealAt(seals, waiver.headSha);
  if ((seal?.id ?? null) !== waiver.sealId) return moved;
  const ended = run.endedAt;
  if (ended === undefined) return moved;
  if (!seal) {
    // Only a run from before sealing began has no seal to wait for.
    const predates = table.length === 0 || ended < sealsSince(sql);
    return predates && same(waiver.scopes, [run.task.split("#")[0] as string]) ? undefined : moved;
  }
  if (evidenceView({ seals, endedAt: ended, now, role: "write" })?.state !== "settlement_failed") return moved;
  return same(waiver.scopes, settlementFor(seals, waiver.headSha, now).unsettled) ? undefined : moved;
}
