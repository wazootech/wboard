import { afterEach, expect, mock, test } from "bun:test";
import { loadWorld } from "./fixtures/board-load.ts";
import { boardPage } from "./fixtures/board-page.ts";

afterEach(() => mock.restore());

const tasks = (org: string) => Array.from({ length: 500 }, (_, i) => `${org}/r${i % 30}#${i + 1}`);
const counted = (asked: string[], route: string) => asked.filter((url) => url === route).length;

test("a board of 500 cards asks only for the cards on screen, four at a time, and not again on a re-render", async () => {
  const w = await loadWorld("load", undefined);
  const page = boardPage(w.get, 12);
  const cards = page.draw(tasks("load"));
  await page.settle();
  expect([counted(page.asked, "api/start-terms"), counted(page.asked, "api/roles")]).toEqual([12, 12]);
  expect(page.most()).toBeLessThanOrEqual(8);
  // One repository read per repository on screen, and the two membership reads and the settings once.
  expect(w.gh.calls.length).toBeLessThan(40);
  const [asked, calls] = [page.asked.length, w.gh.calls.length];
  const realNow = Date.now;
  Date.now = () => realNow() + 61_000;
  try {
    page.draw(tasks("load"));
    await page.settle();
  } finally {
    Date.now = realNow;
  }
  expect([page.asked.length, w.gh.calls.length]).toEqual([asked, calls]);
  // Pointing at a card further down asks for it.
  cards[400]!.fire("pointerenter");
  await page.settle();
  expect(counted(page.asked, "api/start-terms")).toBe(13);
});

test("a card says to try again when GitHub gives no answer, and a click asks again", async () => {
  const w = await loadWorld("retry", undefined);
  let down = true;
  const get = async (url: string) =>
    down ? Response.json({ error: "Try again in a minute." }, { status: 503 }) : w.get(url);
  const page = boardPage(get, 1);
  const [card] = page.draw(["retry/r1#1"]);
  await page.settle();
  const [row, line] = card!.options;
  const button = row!.options[2]!;
  expect([line!.textContent, button.disabled]).toEqual(["Try again in a minute.", false]);
  down = false;
  button.fire("click");
  await page.settle();
  expect(line!.textContent).not.toBe("Try again in a minute.");
  expect(page.asked.filter((url) => url === "api/start-terms")).toHaveLength(2);
});
