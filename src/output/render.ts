import type { Column } from "@/core/board.ts";
import type { Suggestion } from "@/core/next.ts";
import { boardLines, suggestionLines, visibleCards } from "@/output/lines.ts";
import { formatBoard } from "@/output/text.ts";

/** Rendered is what a command prints on each stream, and the exit code it ends with. */
export interface Rendered {
  stdout: string;
  stderr: string;
  code: number;
}

/** RenderOptions say how to print: as JSON, for a terminal (`tty`), or as tab-separated lines for scripts. */
export interface RenderOptions {
  json: boolean;
  tty: boolean;
}

/** NO_TASKS is what `ls` says on stderr when it has no cards to show. */
export const NO_TASKS = "No work items.\n";

/** NOTHING_NEXT is what `next` says on stderr when it has nothing to suggest. */
export const NOTHING_NEXT = "Nothing to suggest: every open work item is held, assigned, or in a pull request.\n";

/** CLEAR clears a terminal screen and moves the cursor home. */
export const CLEAR = "\x1b[2J\x1b[H";

/** empty is the result for no rows, like grep: nothing on stdout (or `[]` for JSON), the message on stderr, exit 1. */
function empty(json: boolean, message: string): Rendered {
  return { stdout: json ? "[]\n" : "", stderr: json ? "" : message, code: 1 };
}

/** renderBoard prints `ls`: JSON columns, the grouped view on a terminal, or one card per line when piped. */
export function renderBoard(columns: Column[], options: RenderOptions & { done: boolean }): Rendered {
  // JSON keeps every column, done included, so only a board with no cards at all counts as empty.
  const shown = options.json ? columns.flatMap((column) => column.cards) : visibleCards(columns, options.done);
  if (shown.length === 0) return empty(options.json, NO_TASKS);
  if (options.json) return { stdout: `${JSON.stringify(columns, null, 2)}\n`, stderr: "", code: 0 };
  const stdout = options.tty ? formatBoard(columns, { done: options.done }) : boardLines(columns, options.done);
  return { stdout, stderr: "", code: 0 };
}

/** suggestionText prints suggestions for a person: the id, title and reason, then the URL on its own line. */
export function suggestionText(suggestions: Suggestion[]): string {
  return suggestions.map(({ task, reason }) => `${task.id}  ${task.title}  (${reason})\n  ${task.url}\n`).join("");
}

/** formatSuggestions prints one suggestion per line, with its reason, for the MCP tool. */
export function formatSuggestions(suggestions: Suggestion[]): string {
  return suggestions.length === 0 ? NOTHING_NEXT : suggestionText(suggestions);
}

/** renderNext prints `next`: JSON, a two-line form on a terminal, or one tab-separated line per suggestion when piped. */
export function renderNext(suggestions: Suggestion[], options: RenderOptions): Rendered {
  if (suggestions.length === 0) return empty(options.json, NOTHING_NEXT);
  if (options.json) return { stdout: `${JSON.stringify(suggestions, null, 2)}\n`, stderr: "", code: 0 };
  const stdout = options.tty ? suggestionText(suggestions) : suggestionLines(suggestions);
  return { stdout, stderr: "", code: 0 };
}

/** frame is one redraw of `ls --watch`: a cleared screen on a terminal, or a block of lines and a blank line when piped. */
export function frame(columns: Column[], options: { tty: boolean; done: boolean }): string {
  const { stdout, stderr } = renderBoard(columns, { ...options, json: false });
  return options.tty ? `${CLEAR}${stdout}${stderr}` : `${stdout}\n`;
}

/** emit writes a result to the process streams and returns its exit code. */
export function emit(rendered: Rendered): number {
  if (rendered.stdout) process.stdout.write(rendered.stdout);
  if (rendered.stderr) process.stderr.write(rendered.stderr);
  return rendered.code;
}
