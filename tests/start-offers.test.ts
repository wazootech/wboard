import { expect, test } from "bun:test";
import { offerPage } from "./fixtures/start-card.ts";

const terms = (hash: string) => ({
  termsHash: hash,
  labels: { bits: "supervised", payer: "you pay" },
  terms: {
    workItem: "acme/app#7",
    payer: { value: {} },
    expiresAt: { value: Date.now() + 3_600_000 },
    budgetCeilingCents: { value: 500 },
    maxWriteRuns: { value: 1 },
    model: { value: { chosen: "m" } },
    bits: { value: {} },
  },
});
const open = { changed: ["model"], reason: "open one differs", continues: { delegation: "dlg_1" } };

// The fake server records what a Start posts, and answers each with the next reply, or an accepted Start.
function server(termsFor: (query: URLSearchParams) => object, ...replies: (() => Promise<Response> | Response)[]) {
  const posts: Record<string, unknown>[] = [];
  const fetch = async (url: string, body?: Record<string, unknown>) => {
    if (body) {
      posts.push(body);
      return replies.shift()?.() ?? Response.json({});
    }
    if (url.startsWith("api/roles")) return Response.json({ roles: ["coder", "writer"] });
    return Response.json(termsFor(new URLSearchParams(url.split("?")[1])));
  };
  return { fetch, posts };
}
const refuse = () => Response.json({ ...terms("h"), ...open }, { status: 409 });
const HOST = "m1|claude-code";

test("a changed role drops the offer to replace the open delegation", async () => {
  const { fetch, posts } = server(() => terms("h"), refuse);
  const page = await offerPage(fetch);
  await page.pick(page.host, HOST);
  await page.pick(page.role, "coder");
  await page.click();
  expect(page.button.textContent).toBe("Start with new terms");
  await page.pick(page.role, "writer");
  expect(page.button.textContent).toBe("Start");
  expect(page.line.textContent).not.toContain("Refused");
  await page.click();
  expect([posts[1]?.role, posts[1]?.supersedes]).toEqual(["writer", undefined]);
});

test("replacement terms are dropped by going to another choice and back", async () => {
  const { fetch, posts } = server((query) => (query.get("supersedes") ? terms("new") : { ...terms("old"), ...open }));
  const page = await offerPage(fetch);
  await page.pick(page.host, "cloud|m");
  await page.click();
  await page.click();
  expect(page.line.textContent).toContain("Replaces dlg_1");
  await page.pick(page.host, HOST);
  await page.pick(page.host, "cloud|m");
  expect(page.line.textContent).not.toContain("Replaces");
  await page.click();
  // The open delegation is offered again; nothing was posted.
  expect([page.button.textContent, posts.length]).toEqual(["Start with new terms", 0]);
});

test("another payer's terms are dropped by going to another choice and back", async () => {
  const confirm = () => Response.json({ confirm: { instead: "org", reason: "the org pays" } }, { status: 409 });
  const { fetch, posts } = server((query) => terms(query.get("payer") ?? "mine"), confirm);
  const page = await offerPage(fetch);
  await page.pick(page.host, "cloud|m");
  await page.click();
  expect(page.button.textContent).toBe("Start with this payer");
  await page.pick(page.host, HOST);
  await page.pick(page.host, "cloud|m");
  await page.click();
  expect([posts[1]?.payer, posts[1]?.termsHash]).toEqual([undefined, "mine"]);
});

test("a refusal that arrives after the choice changed is not offered for the new one", async () => {
  // Away and straight back counts too: the reply was for a pick the person left.
  for (const back of [false, true]) {
    let reply = () => {};
    const late = () => new Promise<Response>((done) => (reply = () => done(refuse())));
    const { fetch, posts } = server(() => terms("cloud"), late);
    const page = await offerPage(fetch);
    await page.pick(page.host, HOST);
    await page.click();
    await page.pick(page.host, "cloud|m");
    if (back) await page.pick(page.host, HOST);
    const line = page.line.textContent;
    reply();
    await Bun.sleep(5);
    expect([page.button.textContent, page.button.disabled, page.line.textContent]).toEqual(["Start", false, line]);
    await page.click();
    expect(posts[1]?.supersedes).toBeUndefined();
  }
});
