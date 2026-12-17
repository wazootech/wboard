import type { Card, Column } from "@/core/board.ts";
import type { Suggestion } from "@/core/next.ts";
import { holderText } from "@/output/text.ts";

/** field makes a value safe for one tab-separated column: tabs and line breaks become spaces. */
export function field(value: string | undefined): string {
  return (value ?? "").replace(/[\t\r\n]+/g, " ");
}

/** row joins fields into one tab-separated line, ending in a newline. */
export function row(fields: (string | undefined)[]): string {
  return `${fields.map(field).join("\t")}\n`;
}

/** visibleCards lists the cards `ls` shows, in board order. Done is left out unless asked for. */
export function visibleCards(columns: Column[], done = false): Card[] {
  return columns.filter((column) => done || column.name !== "done").flatMap((column) => column.cards);
}

/** cardLine is one card for scripts: column, priority or "-", id, holder or empty, title, machine or empty. */
function cardLine(card: Card): string {
  const { column, task, holder } = card;
  return row([
    column,
    task.priority ?? "-",
    task.id,
    holderText(card, { machine: false }),
    task.title,
    holder?.machine,
  ]);
}

/** boardLines prints one card per line for scripts: column, priority or "-", id, holder, title, machine. */
export function boardLines(columns: Column[], done = false): string {
  return visibleCards(columns, done).map(cardLine).join("");
}

/** suggestionLines prints one suggestion per line, id first: id, title, reason, url. */
export function suggestionLines(suggestions: Suggestion[]): string {
  return suggestions.map(({ task, reason }) => row([task.id, task.title, reason, task.url])).join("");
}
