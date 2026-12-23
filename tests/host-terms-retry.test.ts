import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { FactoryRead } from "@/factory/types.ts";
import { cachedFactory } from "@/hosted/factory-cache.ts";
import { keyedCache } from "@/web/cache.ts";
import { boardPage } from "./fixtures/board-page.ts";
import { offerPage } from "./fixtures/start-card.ts";

const HOST = "m1|claude-code";
const offered = {
  termsHash: "hash",
  labels: { bits: "supervised" },
  terms: {
    expiresAt: { value: Date.now() + 3_600_000 },
    budgetCeilingCents: { value: 500 },
    maxWriteRuns: { value: 3 },
    model: { value: { chosen: "m" } },
    bits: { value: {} },
  },
};
const later = (ms: number) => setSystemTime(new Date(Date.now() + ms));
afterEach(() => void setSystemTime());

/** card is a host card over a server whose terms answer and Start reply a test sets. */
async function card(first: object) {
  const server = { terms: first, post: () => Response.json({}), wait: undefined as Promise<void> | undefined };
  const looked: string[] = [];
  const page = await offerPage(async (url, body) => {
    if (url.startsWith("api/roles")) return Response.json({ roles: ["coder"] });
    if (body) return server.post();
    looked.push(new URL(url, "https://board").searchParams.get("role") ?? "");
    const answer = server.terms;
    await server.wait;
    return Response.json(answer);
  });
  page.offers.choices = [HOST, "m1|codex"];
  await page.refresh();
  await page.pick(page.role, "coder");
  return { page, server, looked };
}

describe("terms that failed are asked for again (#440)", () => {
  test.each([{ error: "No answer." }, { fix: "the factory is refused" }])(
    "on a refresh a minute later, keeping the pick: %p",
    async (failure) => {
      const { page, server, looked } = await card(failure);
      const [role, options, before] = [page.role, [...page.role.options], looked.length];
      later(59_000);
      await page.refresh();
      expect(looked).toHaveLength(before);
      server.terms = offered;
      later(2_000);
      await page.refresh();
      expect(looked.slice(before)).toEqual(["coder"]);
      expect(page.line.textContent).toContain("role coder · model m");
      expect([page.host.value, page.role, page.role.value]).toEqual([HOST, role, "coder"]);
      expect([...page.role.options]).toEqual(options);
      // Terms that were read are not read again, however old.
      later(2 * 3_600_000);
      await page.refresh();
      expect(looked.slice(before)).toEqual(["coder"]);
    },
  );

  test("a card out of view waits until it shows", async () => {
    let answer: object = { error: "No answer." };
    const get = async (url: string) => Response.json(url.startsWith("api/roles") ? { roles: [] } : answer);
    const page = boardPage(get, 1, 15_000, HOST);
    const [node] = page.draw(["acme/app#1"]);
    await page.settle();
    const asked = () => page.asked.filter((url) => url === "api/start-terms").length;
    later(61_000);
    answer = offered;
    page.draw(["acme/app#1"]);
    await page.settle();
    expect(asked()).toBe(1);
    page.see(node!, true);
    await page.settle();
    expect(asked()).toBe(2);
  });

  test("a refresh while a new pick loads asks for nothing more", async () => {
    const { page, server, looked } = await card({ error: "No answer." });
    server.wait = new Promise(() => {});
    await page.pick(page.role, "");
    const asked = looked.length;
    later(61_000);
    await page.refresh();
    expect(looked).toHaveLength(asked);
  });

  test("a card that failed again while out of view waits its minute", async () => {
    const get = async (url: string) => Response.json(url.startsWith("api/roles") ? { roles: [] } : { error: "no" });
    const page = boardPage(get, 1, 15_000, HOST);
    const [node] = page.draw(["acme/app#1"]);
    await page.settle();
    const asked = () => page.asked.filter((url) => url === "api/start-terms").length;
    later(61_000);
    page.draw(["acme/app#1"]);
    await page.settle();
    (node!.options[0]!.options[0] as typeof node)!.fire("change");
    await page.settle();
    page.see(node!, true);
    await page.settle();
    expect(asked()).toBe(2);
  });

  test("a presence-only pick asks for nothing, then or later", async () => {
    const { page, looked } = await card({ error: "No answer." });
    await page.pick(page.host, "m1|codex");
    const asked = looked.length;
    later(61_000);
    await page.refresh();
    later(61_000);
    await page.refresh();
    expect(looked).toHaveLength(asked);
    expect(page.line.textContent).toStartWith("Presence only");
  });

  test("an answer that arrives after the pick moved on is not shown", async () => {
    const { page, server } = await card({ error: "No answer." });
    let release = () => {};
    server.terms = offered;
    server.wait = new Promise((done) => (release = done));
    later(61_000);
    await page.refresh();
    await page.pick(page.host, "m1|codex");
    release();
    await page.settle();
    expect(page.line.textContent).toStartWith("Presence only");
  });

  test("an offer for another payer is left alone", async () => {
    const { page, server, looked } = await card(offered);
    server.post = () => Response.json({ confirm: { instead: "org", reason: "the org pays" } }, { status: 409 });
    server.terms = { fix: "no" };
    await page.click();
    expect(page.button.textContent).toBe("Start with this payer");
    const asked = looked.length;
    later(61_000);
    await page.refresh();
    expect(looked).toHaveLength(asked);
  });
});

describe("a host card's Start keeps to its role (#440)", () => {
  const open = { continues: { delegation: "dlg_1", writeRuns: 1, max: 3 }, changed: ["model"], reason: "x differs" };

  test("the refusal shows, and the new terms are asked for with the role", async () => {
    const { page, looked } = await card({ ...offered, ...open });
    expect(page.line.textContent).toContain("Refused: model x differs");
    const before = looked.length;
    await page.click();
    await page.click();
    expect(looked.slice(before)).toEqual(["coder"]);
  });

  test("terms a Start used are read again for the role", async () => {
    const { page, looked } = await card(offered);
    const before = looked.length;
    await page.click();
    await page.refresh();
    expect(looked.slice(before)).toEqual(["coder"]);
  });

  test("an hour that rolled over keeps the host line", async () => {
    const hour = 3_600_000;
    const at = Math.ceil(Date.now() / hour) * hour;
    const timed = (expiresAt: number) => ({
      ...offered,
      terms: { ...offered.terms, payer: { value: {} }, expiresAt: { value: expiresAt } },
    });
    const { page, server } = await card(timed(at));
    let posts = 0;
    server.post = () =>
      posts++ ? Response.json({}) : Response.json({ ...timed(at + hour), changed: ["expiresAt"] }, { status: 409 });
    await page.click();
    expect(posts).toBe(2);
    expect(page.line.textContent).toContain("role coder");
    expect(page.line.textContent).toContain("no spending limit is enforced");
    expect(page.line.textContent).not.toContain("$5.00");
  });
});

test("a factory read that works clears the failure previews reuse", async () => {
  let down = true;
  const read = async (): Promise<FactoryRead> => {
    if (down) throw new Error("down");
    return { found: false };
  };
  const cache = keyedCache<FactoryRead>(60_000);
  const preview = cachedFactory("token-z", read, cache, true);
  await expect(preview("o/z")).rejects.toThrow("down");
  down = false;
  await cachedFactory("token-z", read, cache)("o/z", true);
  expect(await preview("o/z")).toEqual({ found: false });
});
