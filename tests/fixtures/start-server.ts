import { offerPage } from "./start-card.ts";

/** terms makes a reply whose hash shows in the line. */
export const terms = (hash: string, payer = "you pay") => ({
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
/** open is a refusal that offers to replace dlg_1. */
export const open = { changed: ["model"], reason: "open one differs", continues: { delegation: "dlg_1" } };
/** HOST is the host choice. */
export const HOST = "m1|claude-code";
/** CLOUD is the cloud choice. */
export const CLOUD = "cloud|m";

/** Flow is which answer the server gives a cloud Start. */
export type Flow = "start" | "confirm" | "supersede";

/** server is a fake that holds every terms and Start request until a test releases it. */
export function server(flow: Flow, hold = true) {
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
    const refused = flow === "supersede" && !supersedes && query.get("runner") === "cloud";
    return Response.json(refused ? { ...shown, ...open } : shown);
  };
  const fetch = async (url: string, body?: Record<string, unknown>) => {
    if (url.startsWith("api/roles")) return Response.json({ roles });
    if (body) posts.push(body);
    // A host's terms are not held: the flows here are about what arrives late for the cloud.
    if (!server.hold || (!body && url.includes("runner=m1"))) return answer(url, body);
    return new Promise<Response>((done) => held.push(() => done(answer(url, body))));
  };
  const server = { fetch, posts, held, hold, setRoles: (next: string[]) => (roles = next) };
  return server;
}
/** Server is the fake server. */
export type Server = ReturnType<typeof server>;
/** Page is the rendered Start control. */
export type Page = Awaited<ReturnType<typeof offerPage>>;

/** shows reads what the card says its click may send. */
export const shows = (page: Page) => {
  const text = page.line.textContent;
  const hash = /\[(h-[^\]]+)\]/.exec(text)?.[1];
  return {
    termsHash: hash,
    payer: hash && text.includes("org pays") ? "org" : undefined,
    supersedes: /Replaces (\w+)/.exec(text)?.[1],
    label: page.button.textContent,
  };
};
/** sent reads what a POST did send. */
export const sent = (post: Record<string, unknown>) => ({
  termsHash: post.termsHash,
  payer: post.payer,
  supersedes: post.supersedes,
});

/** reply releases one held answer. */
export const reply = async (page: Page, from: Server, which: "first" | "last" = "first") => {
  (which === "first" ? from.held.shift() : from.held.pop())?.();
  await page.settle();
};
/** STEPS are what a test can do to the page, by name. */
export const STEPS = {
  click: (page: Page) => page.click(),
  reply: (page: Page, from: Server) => reply(page, from),
  newest: (page: Page, from: Server) => reply(page, from, "last"),
  refresh: (page: Page) => page.refresh(),
  host: (page: Page) => page.pick(page.host, HOST),
  cloud: (page: Page) => page.pick(page.host, CLOUD),
  rebuild: async (page: Page) => {
    page.offers.choices = page.offers.choices.length === 2 ? [HOST, CLOUD, "cloud|other"] : [HOST, CLOUD];
    await page.refresh();
  },
};
/** Step names one of STEPS. */
export type Step = keyof typeof STEPS;
