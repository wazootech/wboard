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

test("tabbing to a card asks for its terms, and a hung read frees the queue with try again", async () => {
  const w = await loadWorld("hung", undefined);
  const get = (url: string) => (url.includes("%231&") ? new Promise<Response>(() => {}) : w.get(url));
  const page = boardPage(get, 5, 20);
  const cards = page.draw(Array.from({ length: 10 }, (_, i) => `hung/r1#${i + 1}`));
  await page.settle();
  expect(counted(page.asked, "api/start-terms")).toBe(5);
  expect(cards[0]!.options[1]!.textContent).toBe("No answer. Click Start to try again.");
  cards[9]!.fire("focusin");
  await page.settle();
  expect(counted(page.asked, "api/start-terms")).toBe(6);
});

test("in an outage, refreshes read a repository's roles again only after a pause", async () => {
  const w = await loadWorld("pause", undefined);
  const get = async (url: string) =>
    url.startsWith("api/roles") ? Response.json({ error: "down" }, { status: 503 }) : w.get(url);
  const page = boardPage(get, 8);
  const tasks = Array.from({ length: 8 }, (_, i) => `pause/r1#${i + 1}`);
  page.draw(tasks);
  await page.settle();
  const realNow = Date.now;
  const roles = () => counted(page.asked, "api/roles");
  const first = roles();
  try {
    page.draw(tasks);
    await page.settle();
    expect(roles()).toBe(first);
    Date.now = () => realNow() + 31_000;
    page.draw(tasks);
    await page.settle();
    expect(roles()).toBe(first + 1);
  } finally {
    Date.now = realNow;
  }
});

test("roles read again by a refresh go through the queue, four cards at a time", async () => {
  const w = await loadWorld("queued", undefined);
  let down = true;
  let flying = 0;
  let most = 0;
  const get = async (url: string) => {
    if (!url.startsWith("api/roles")) return w.get(url);
    if (down) return Response.json({ error: "down" }, { status: 503 });
    most = Math.max(most, ++flying);
    await Bun.sleep(30);
    flying -= 1;
    return Response.json({ roles: [] });
  };
  const page = boardPage(get, 10);
  const tasks = Array.from({ length: 10 }, (_, i) => `queued/r${i}#1`);
  page.draw(tasks);
  await page.settle();
  down = false;
  const realNow = Date.now;
  Date.now = () => realNow() + 31_000;
  try {
    page.draw(tasks);
    await page.settle();
  } finally {
    Date.now = realNow;
  }
  expect([counted(page.asked, "api/roles"), most]).toEqual([20, 4]);
});
