import { expect, test } from "bun:test";
import { offerPage } from "./fixtures/start-card.ts";

// The terms' hash is in the line, so a test can read which terms a card shows.
const terms = (hash: string, payer = "you pay") => ({
  termsHash: hash,
  labels: { bits: `[${hash}]`, payer },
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
const HOST = "m1|claude-code";
const CLOUD = "cloud|m";

/** Flow is which answer the server gives a cloud Start. */
type Flow = "start" | "confirm" | "supersede";

// The fake server holds every terms and Start request until a test releases it.
function server(flow: Flow, hold = true) {
  const posts: Record<string, unknown>[] = [];
  const held: (() => void)[] = [];
  let confirmed = false;
  let roles = ["coder", "writer"];
  const answer = (url: string, body?: Record<string, unknown>) => {
    if (body) {
      if (body.runner === "m1" && flow === "supersede" && !body.supersedes)
        return Response.json({ ...terms("host"), ...open }, { status: 409 });
      if (flow !== "confirm" || confirmed || body.runner !== "cloud") return Response.json({});
      confirmed = true;
      return Response.json({ confirm: { instead: "org", reason: "the org pays" } }, { status: 409 });
    }
    const query = new URLSearchParams(url.split("?")[1]);
    const [payer, supersedes] = [query.get("payer"), query.get("supersedes")];
    const shown = terms(`h-${payer ?? "mine"}-${supersedes ?? "new"}`, payer ? "org pays" : "you pay");
    return Response.json(flow === "supersede" && !supersedes ? { ...shown, ...open } : shown);
  };
  const fetch = async (url: string, body?: Record<string, unknown>) => {
    if (url.startsWith("api/roles")) return Response.json({ roles });
    if (body) posts.push(body);
    if (!server.hold) return answer(url, body);
    return new Promise<Response>((done) => held.push(() => done(answer(url, body))));
  };
  const server = { fetch, posts, held, hold, setRoles: (next: string[]) => (roles = next) };
  return server;
}
type Server = ReturnType<typeof server>;
type Page = Awaited<ReturnType<typeof offerPage>>;

// What the card shows says what its click may send; `sent` is what the POST did send.
const shows = (page: Page) => {
  const text = page.line.textContent;
  const hash = /\[(h-[^\]]+)\]/.exec(text)?.[1];
  return {
    termsHash: hash,
    payer: hash && text.includes("org pays") ? "org" : undefined,
    supersedes: /Replaces (\w+)/.exec(text)?.[1],
    label: page.button.textContent,
  };
};
const sent = (post: Record<string, unknown>) => ({
  termsHash: post.termsHash,
  payer: post.payer,
  supersedes: post.supersedes,
});

const reply = async (page: Page, from: Server, which: "first" | "last" = "first") => {
  (which === "first" ? from.held.shift() : from.held.pop())?.();
  await page.settle();
};
const STEPS = {
  click: (page: Page) => page.click(),
  reply: (page: Page, from: Server) => reply(page, from),
  newest: (page: Page, from: Server) => reply(page, from, "last"),
  refresh: (page: Page) => page.refresh(),
  host: (page: Page) => page.pick(page.host, HOST),
  cloud: (page: Page) => page.pick(page.host, CLOUD),
};
type Step = keyof typeof STEPS;
const FLOWS: Record<Flow, Step[]> = {
  start: ["reply", "click", "reply"],
  confirm: ["reply", "click", "reply", "reply", "click", "reply"],
  supersede: ["reply", "click", "click", "reply", "click", "reply"],
};
const CUTS: Step[][] = [["refresh"], ["host"], ["host", "cloud"], ["cloud"], ["newest"], ["click"]];

// Runs the steps, checking at every click that a POST it makes is what the card showed.
async function run(flow: Flow, steps: Step[]) {
  const from = server(flow);
  const page = await offerPage(from.fetch);
  await page.pick(page.host, CLOUD);
  const bad: string[] = [];
  const check = async (step: Step) => {
    const before = shows(page);
    const cloud = page.host.value === CLOUD;
    const count = from.posts.length;
    await STEPS[step](page, from);
    if (step !== "click" || from.posts.length === count || !cloud) return;
    const post = sent(from.posts[count]!);
    const { label, ...expected } = before;
    const labelled =
      (!post.payer || label === "Start with this payer") && (!post.supersedes || label === "Start with these terms");
    if (!Bun.deepEquals(post, expected) || !labelled) bad.push(JSON.stringify({ flow, steps, before, post }));
  };
  for (const step of steps) await check(step);
  // Whatever happened, let every reply arrive and click once more.
  while (from.held.length) await check("reply");
  await check("click");
  return { bad, posts: from.posts };
}

test("undisturbed, each flow posts what it offered", async () => {
  expect(sent((await run("start", FLOWS.start)).posts[0]!).termsHash).toBe("h-mine-new");
  expect(sent((await run("confirm", FLOWS.confirm)).posts[1]!)).toMatchObject({ payer: "org" });
  expect(sent((await run("supersede", FLOWS.supersede)).posts[0]!)).toMatchObject({ supersedes: "dlg_1" });
});

test.each(Object.keys(FLOWS) as Flow[])(
  "%s: whatever a refresh, a changed choice or a late reply does, a click sends what the card showed",
  async (flow) => {
    const script = FLOWS[flow];
    const bad: string[] = [];
    for (let first = 0; first <= script.length; first++)
      for (let second = first; second <= script.length; second++)
        for (const a of CUTS)
          for (const b of CUTS) {
            const steps = [...script.slice(0, first), ...a, ...script.slice(first, second), ...b];
            bad.push(...(await run(flow, [...steps, ...script.slice(second)])).bad);
          }
    expect(bad.slice(0, 3)).toEqual([]);
  },
  60_000,
);

test("a payer to confirm that arrives after a refresh is not sent by the new card", async () => {
  const from = server("confirm");
  const page = await offerPage(from.fetch);
  await page.pick(page.host, CLOUD);
  await reply(page, from);
  await page.click();
  await page.refresh();
  while (from.held.length) await reply(page, from);
  expect([page.button.textContent, shows(page).payer]).toEqual(["Start", undefined]);
  await page.click();
  expect(from.posts[1]?.payer).toBeUndefined();
});

test("replacement terms that load after a refresh are not sent by the new card", async () => {
  const from = server("supersede");
  const page = await offerPage(from.fetch);
  await page.pick(page.host, CLOUD);
  await reply(page, from);
  await page.click();
  await page.click();
  await page.refresh();
  while (from.held.length) await reply(page, from);
  await page.click();
  expect([page.button.textContent, from.posts.length]).toEqual(["Start with new terms", 0]);
});

// Each row stops with one reply held; the choice then changes, and the reply must paint nothing over the new one.
const LATE: [string, Flow, Step[]][] = [
  ["a plain look", "start", []],
  ["replacement terms", "supersede", ["reply", "click", "click"]],
  ["a payer's terms", "confirm", ["reply", "click", "reply"]],
  ["a refused Start", "confirm", ["reply", "click"]],
  ["a host refusal", "supersede", ["reply", "host", "click"]],
];
test.each(LATE)("%s arriving after the choice changed is not shown", async (_name, flow, steps) => {
  const from = server(flow);
  const page = await offerPage(from.fetch);
  await page.pick(page.host, CLOUD);
  for (const step of steps) await STEPS[step](page, from);
  await page.pick(page.host, page.host.value === HOST ? CLOUD : HOST);
  const line = page.line.textContent;
  while (from.held.length) await reply(page, from, "last");
  // Terms the new choice asked for may arrive; the held reply's must not be among what is shown.
  if (page.host.value === HOST) expect(page.line.textContent).toBe(line);
  else expect(page.line.textContent).not.toContain("[host]");
  expect([page.button.textContent, page.button.disabled]).toEqual(["Start", false]);
});

test("a changed role drops the offer to replace the open delegation", async () => {
  const from = server("supersede", false);
  const page = await offerPage(from.fetch);
  await page.pick(page.role, "coder");
  await page.click();
  expect(page.button.textContent).toBe("Start with new terms");
  await page.pick(page.role, "writer");
  expect(page.button.textContent).toBe("Start");
  expect(page.line.textContent).not.toContain("Refused");
  await page.click();
  expect([from.posts[1]?.role, from.posts[1]?.supersedes]).toEqual(["writer", undefined]);
});

test("a role the factory dropped is not sent by the card that showed it", async () => {
  const from = server("start", false);
  const page = await offerPage(from.fetch);
  await page.pick(page.role, "coder");
  from.setRoles(["writer"]);
  const realNow = Date.now;
  Date.now = () => realNow() + 61_000;
  try {
    await page.refresh();
    await page.click();
  } finally {
    Date.now = realNow;
  }
  expect([from.posts.length, from.posts[0]?.role]).toEqual([1, undefined]);
});

test.each([
  ["a sent Start", () => Response.json({})],
  ["refused terms", () => Response.json({ ...terms("h-x-y"), changed: ["model"] }, { status: 409 })],
])("after %s the next card asks for terms again", async (_name, answered) => {
  const from = server("start", false);
  let looks = 0;
  const page = await offerPage(async (url, body) => {
    if (body) return answered();
    if (url.startsWith("api/start-terms")) looks++;
    return from.fetch(url, body);
  });
  await page.pick(page.host, CLOUD);
  await page.click();
  await page.refresh();
  expect(looks).toBe(2);
});

test("both menus have accessible names", async () => {
  const page = await offerPage(server("start", false).fetch);
  expect([page.host.attributes["aria-label"], page.role.attributes["aria-label"]]).toEqual([
    "Host and harness",
    "Factory role",
  ]);
});

test("a click while terms load, or with none to show, only asks for terms", async () => {
  const from = server("start");
  const page = await offerPage(from.fetch);
  await page.pick(page.host, CLOUD);
  await page.click();
  expect(from.posts).toEqual([]);
  // The look fails: the card says so, and a click on it asks again.
  const failing = await offerPage(async (url, body) => (body ? from.fetch(url, body) : Response.json({ roles: [] })));
  await failing.pick(failing.host, CLOUD);
  expect(failing.line.textContent).toBe("Terms unavailable");
  await failing.click();
  expect(from.posts).toEqual([]);
});

test("a changed choice does not turn the button on while a Start is in flight", async () => {
  const from = server("start");
  const page = await offerPage(from.fetch);
  await page.click();
  await page.pick(page.host, CLOUD);
  await reply(page, from, "last");
  expect(page.line.textContent).toContain("[h-mine-new]");
  expect([page.button.disabled, page.button.textContent]).toEqual([true, "Starting…"]);
});

// The hour rolled over: the same terms, an hour later, are granted without a word, unless the pick has changed.
test.each([false, true])("a rolled-over hour is retried (choice changed: %p)", async (changed) => {
  const from = server("start", false);
  const posts: Record<string, unknown>[] = [];
  const hour = 3_600_000;
  const at = Math.ceil(Date.now() / hour) * hour;
  const timed = (hash: string, expiresAt: number) => ({
    ...terms(hash),
    terms: { ...terms(hash).terms, expiresAt: { value: expiresAt } },
  });
  let release = () => {};
  const page = await offerPage(async (url, body) => {
    if (!body) return url.startsWith("api/roles") ? from.fetch(url) : Response.json(timed("h-old", at));
    posts.push(body);
    if (posts.length > 1) return Response.json({});
    const next = { ...timed("h-next", at + hour), changed: ["expiresAt"] };
    return new Promise<Response>((done) => (release = () => done(Response.json(next, { status: 409 }))));
  });
  await page.pick(page.host, CLOUD);
  await page.click();
  if (changed) await page.pick(page.host, HOST);
  release();
  await page.settle();
  expect(posts.map((post) => post.termsHash)).toEqual(changed ? ["h-old"] : ["h-old", "h-next"]);
});
