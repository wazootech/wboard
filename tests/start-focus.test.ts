import { expect, test } from "bun:test";
import { PAGE as page } from "@/web/assets.ts";

// The page's render runs here over a board whose menus are rebuilt, as a refresh does.
const source = /\n {6}function render\(columns\) \{[\s\S]*?\n {6}\}\n/.exec(page.replaceAll("\r\n", "\n"))?.[0];

test("a refresh keeps focus on the Start menu that had it", () => {
  const focused: string[] = [];
  const menu = (name: string) => ({ dataset: { startMenu: name }, focus: () => focused.push(name) });
  const document = {
    activeElement: menu("host acme/app#8"),
    getElementById: () => ({ replaceChildren: () => {} }),
    querySelectorAll: () => [menu("host acme/app#7"), menu("host acme/app#8")],
  };
  const render = new Function(
    "document",
    "composers",
    "columnSection",
    "showSpend",
    `let deferred, composing; ${source}; return render;`,
  )(document, new Map(), String, () => {}) as (columns: unknown[]) => void;
  render([]);
  expect(focused).toEqual(["host acme/app#8"]);
});
