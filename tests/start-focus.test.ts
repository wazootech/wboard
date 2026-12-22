import { expect, test } from "bun:test";
import { PAGE as page } from "@/web/assets.ts";

// The page's render runs here over a board that takes focus from what it moves, as a refresh does.
const source = /\n {6}function render\(columns, done, offBoard\) \{[\s\S]*?\n {6}\}\n/.exec(
  page.replaceAll("\r\n", "\n"),
)?.[0];

test("a refresh keeps focus on a moved Start block, and drops blocks only on a whole view", () => {
  let focused = 0;
  const scrolls: unknown[] = [];
  const dropped: unknown[] = [];
  const menu = {
    isConnected: true,
    focus: (o?: { preventScroll?: boolean }) => (focused++, scrolls.push(o?.preventScroll !== true)),
  };
  const document = {
    activeElement: menu as object,
    getElementById: () => ({ replaceChildren: () => (document.activeElement = {}) }),
  };
  const render = new Function(
    "window",
    "document",
    "composers",
    "columnSection",
    "showSpend",
    "dropStarts",
    `let deferred, composing; ${source}; return render;`,
  )(
    { scrollTo: () => {} },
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
  // The person may have scrolled away from the menu, so taking focus back never scrolls the board.
  expect(scrolls).toEqual([false, false]);
});

test("a refresh tells render whether the view is whole, so blocks of departed work items are dropped", async () => {
  const text = page.replaceAll("\r\n", "\n");
  const refresh = /\n {6}async function refresh\(\) \{[\s\S]*?\n {6}\}\n/.exec(text)?.[0];
  const seen: unknown[] = [];
  const element = { dataset: {}, textContent: "" };
  const run = new Function(
    "seen",
    "element",
    `let signOut, runners, plan, feedbackLogin, viewerTeams, readAt;
    const document = { getElementById: () => element }, status = element, startNote = () => "", showAge = () => {};
    const title = { set() {}, reset() {} }, fetch = async () => ({ json: async () => [] });
    const readBoard = async (each) => [false, true].forEach((done) => each({ columns: [], done, readAt: 1, offBoard: done ? ["item"] : undefined }));
    const render = (columns, done, offBoard) => seen.push([done, offBoard]);
    ${refresh}; return refresh();`,
  ) as (seen: unknown[], element: object) => Promise<void>;
  await run(seen, element);
  expect(seen).toEqual([
    [false, undefined],
    [true, ["item"]],
  ]);
});
