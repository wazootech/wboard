import type { Card, Column } from "@/core/board.ts";

/** holderText says who holds a card, as "codex via ethan" or "ethan". */
export function holderText(card: Card): string {
  const holder = card.holder;
  if (!holder) return "";
  const who = holder.agent ? `${holder.agent} via ${holder.login}` : holder.login;
  return holder.stale ? `${who} (stale)` : who;
}

function line(card: Card): string {
  const parts = [card.task.priority ?? "--", card.task.id, card.task.title];
  const who = holderText(card) || card.task.assignees.map((login) => `@${login}`).join(" ");
  if (who) parts.push(`[${who}]`);
  if (card.holder?.note) parts.push(`- ${card.holder.note}`);
  const sessions = card.task.sessions?.length ?? 0;
  if (sessions > 0) parts.push(`(${sessions} past session${sessions === 1 ? "" : "s"})`);
  return `  ${parts.join("  ")}`;
}

/** formatBoard prints non-empty columns as plain text, one card per line. Done is left out unless asked for. */
export function formatBoard(columns: Column[], options: { done?: boolean } = {}): string {
  const out: string[] = [];
  for (const column of columns) {
    if (column.cards.length === 0 || (column.stage === "done" && !options.done)) continue;
    out.push(`${column.stage} (${column.cards.length})`, ...column.cards.map(line), "");
  }
  return out.length > 0 ? out.join("\n") : "No tasks.\n";
}
