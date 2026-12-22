import { expect, test } from "bun:test";
import { PAGE as page } from "@/web/assets.ts";

// The page's render runs here over a board that takes focus from what it moves, as a refresh does.
const source = /\n {6}function render\(columns, done\) \{[\s\S]*?\n {6}\}\n/.exec(page.replaceAll("\r\n", "\n"))?.[0];

test("a refresh keeps focus on a moved Start block, and drops blocks only on a whole view", () => {
  let focused = 0;
  const dropped: unknown[] = [];
  const menu = { isConnected: true, focus: () => focused++ };
  const document = {
    activeElement: menu as object,
    getElementById: () => ({ replaceChildren: () => (document.activeElement = {}) }),
  };
  const render = new Function(
    "document",
    "composers",
    "columnSection",
    "showSpend",
    "dropStarts",
    `let deferred, composing; ${source}; return render;`,
  )(
    document,
    new Map(),
    String,
    () => {},
    (columns: unknown) => dropped.push(columns),
  ) as (columns: unknown[], done: boolean) => void;
  render([], false);
  expect([focused, dropped.length]).toEqual([1, 0]);
  document.activeElement = menu;
  render([], true);
  expect([focused, dropped.length]).toEqual([2, 1]);
});
