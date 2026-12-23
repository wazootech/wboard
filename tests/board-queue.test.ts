import { afterEach, expect, mock, test } from "bun:test";
import { PAGE } from "@/web/assets.ts";
import { loadWorld } from "./fixtures/board-load.ts";
import { boardPage } from "./fixtures/board-page.ts";

afterEach(() => mock.restore());

const tick = () => Bun.sleep(5);
const tasks = (org: string) => Array.from({ length: 10 }, (_, i) => `${org}/r1#${i + 1}`);

/** held is a page whose terms reads wait until released, and then get no answer. */
async function held(org: string) {
  const w = await loadWorld(org, undefined);
  const waiting: (() => void)[] = [];
  const get = async (url: string) => {
    if (!url.startsWith("api/start-terms")) return w.get(url);
    await new Promise<void>((go) => waiting.push(go));
    return Response.json({ error: "down" }, { status: 503 });
  };
  const page = boardPage(get, 10);
  const cards = page.draw(tasks(org));
  await tick();
  /** release answers each terms read in turn until none is asked for. */
  const release = async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      next();
      await tick();
    }
    await page.settle();
  };
  const terms = () => page.asked.filter((url) => url === "api/start-terms").length;
  return { page, cards, release, terms };
}

test("a card scrolled past while it waited is not asked for", async () => {
  const { page, cards, release, terms } = await held("past");
  expect(terms()).toBe(4);
  page.see(cards[9]!, false);
  await release();
  expect(terms()).toBe(9);
});

test("a card used while it waited is asked for once", async () => {
  const { cards, release, terms } = await held("used");
  cards[9]!.fire("focusin");
  await release();
  expect(terms()).toBe(10);
});

test("a card that left todo before it was seen is no longer watched", async () => {
  const w = await loadWorld("dropped", undefined);
  const page = boardPage(w.get, 0);
  const [card] = page.draw(["dropped/r1#1"]);
  page.dropStarts([{ cards: [] }]);
  expect(page.unobserved).toEqual([card!]);
});

test("a runners read with no answer keeps the list the board has", async () => {
  const source = /async function refresh\(\) \{[\s\S]*?\n {6}\}\n/.exec(PAGE.replaceAll("\r\n", "\n"))![0];
  const element = { textContent: "", hidden: false };
  const globals = {
    signOut: "",
    fetch: async () => Response.json({ error: "down" }, { status: 503 }),
    document: { getElementById: () => element },
    startNote: () => "",
    readBoard: async () => {},
    status: { dataset: {}, textContent: "" },
    title: { reset() {} },
  };
  const last = [{ id: "m1" }];
  const page = new Function(
    ...Object.keys(globals),
    "last",
    `let runners = last, plan;\n${source}\nreturn { refresh, runners: () => runners };`,
  )(...Object.values(globals), last) as { refresh(): Promise<void>; runners(): unknown };
  await page.refresh();
  expect(page.runners()).toBe(last);
});
