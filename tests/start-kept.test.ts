import { expect, test } from "bun:test";
import { offerPage } from "./fixtures/start-card.ts";
import {
  CLOUD,
  type Flow,
  HOST,
  open,
  type Page,
  reply,
  sent,
  server,
  shows,
  type Step,
  STEPS,
  terms,
} from "./fixtures/start-server.ts";

// How far each flow goes before its offer is on the way, and what the offer's click must post.
const OFFERS: [Flow, Step[], string, object][] = [
  ["confirm", ["reply", "click"], "Start with this payer", { payer: "org", termsHash: "h-org-new" }],
  ["supersede", ["reply", "click", "click"], "Start with these terms", { supersedes: "dlg_1" }],
];

test.each(OFFERS)("%s: an offer survives refreshes and posts what it shows", async (flow, steps, label, posted) => {
  const from = server(flow);
  const page = await offerPage(from.fetch);
  await page.pick(page.host, CLOUD);
  for (const step of steps) await STEPS[step](page, from);
  // A refresh while the reply is still on its way.
  const { button } = page;
  await page.refresh();
  while (from.held.length) await reply(page, from);
  for (let beat = 0; beat < 5; beat++) await page.refresh();
  expect([page.button, page.button.textContent]).toEqual([button, label]);
  const { label: _, ...expected } = shows(page);
  const count = from.posts.length;
  await page.click();
  expect(sent(from.posts[count]!)).toEqual(expected);
  expect(sent(from.posts[count]!)).toMatchObject(posted);
});

test("a host's offer survives a refresh, and a second refusal posts the replacement its card names", async () => {
  const refusal = { ...terms("h-host"), ...open };
  const posts: Record<string, unknown>[] = [];
  const from = server("start", false);
  const page = await offerPage(async (url, body) => {
    if (!body) return from.fetch(url);
    posts.push(body);
    return posts.length < 3 ? Response.json(refusal, { status: 409 }) : Response.json({});
  });
  await page.click();
  await page.refresh();
  expect(page.button.textContent).toBe("Start with new terms");
  await page.click();
  await page.refresh();
  expect(page.line.textContent).toContain("Replaces dlg_1");
  await page.click();
  await page.refresh();
  await page.click();
  expect(posts.map((post) => [post.supersedes, post.termsHash])).toEqual([
    [undefined, "h-mine-new"],
    ["dlg_1", "h-mine-dlg_1"],
    ["dlg_1", "h-host"],
  ]);
});

// What a board refresh may bring that does, or does not, change what a block offers.
test.each<[string, (page: Page) => void, boolean]>([
  ["a new cloud model", (page) => (page.offers.choices = [HOST, CLOUD, "cloud|other"]), true],
  ["the picked choice gone", (page) => (page.offers.choices = [HOST]), true],
  ["the same choices in another order", (page) => (page.offers.choices = [CLOUD, HOST]), false],
  ["a new default after a pick", (page) => (page.offers.selected = HOST), false],
  ["the work item leaving todo", (page) => page.dropStarts([{ cards: [] }]), true],
  [
    "the work item being held",
    (page) => page.dropStarts([{ cards: [{ column: "todo", holder: {}, task: { id: "acme/app#7" } }] }]),
    true,
  ],
  [
    "the work item staying",
    (page) => page.dropStarts([{ cards: [{ column: "todo", task: { id: "acme/app#7" } }] }]),
    false,
  ],
])("%s drops the offer: %#", async (_name, change, dropped) => {
  const from = server("confirm", false);
  const page = await offerPage(from.fetch);
  await page.pick(page.host, CLOUD);
  await page.click();
  expect(page.button.textContent).toBe("Start with this payer");
  change(page);
  await page.refresh();
  expect(page.button.textContent).toBe(dropped ? "Start" : "Start with this payer");
});

test("a new default choice rebuilds the block when the person has not picked", async () => {
  const page = await offerPage(server("start", false).fetch);
  const { button } = page;
  page.offers.selected = CLOUD;
  await page.refresh();
  expect([page.button === button, page.host.value]).toEqual([false, CLOUD]);
});

test("two cards keep their own offers", async () => {
  const from = server("confirm", false);
  const page = await offerPage(from.fetch);
  await page.pick(page.host, CLOUD);
  await page.click();
  const other = page.draw("acme/app#8");
  await page.settle();
  await page.refresh();
  expect([page.button.textContent, other.button.textContent]).toEqual(["Start with this payer", "Start"]);
  expect(page.draw("acme/app#8").button).toBe(other.button);
});

test("a lost Start says so, and the next refresh offers Start again", async () => {
  const from = server("start", false);
  const page = await offerPage(async (url, body) => {
    if (body) throw new Error("offline");
    return from.fetch(url);
  });
  await page.click();
  expect(page.button.textContent).toBe("Failed: no answer");
  await page.refresh();
  expect([page.button.textContent, page.button.disabled]).toEqual(["Start", false]);
});

test("once an offer's Start is sent, the next refresh offers a plain Start", async () => {
  const from = server("confirm", false);
  const page = await offerPage(from.fetch);
  await page.pick(page.host, CLOUD);
  await page.click();
  await page.click();
  expect([page.button.textContent, page.button.disabled]).toEqual(["Sent", true]);
  await page.refresh();
  expect([page.button.textContent, page.button.disabled]).toEqual(["Start", false]);
});
