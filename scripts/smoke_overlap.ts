/**
 * smoke_overlap.ts runs overlapping requests in one Worker isolate, ending the first before what it began has settled.
 * Only the real runtime has the rule this breaks: a request cannot wait on a promise another request made.
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { HOSTED_BINDINGS, signIn } from "./smoke_hosted.ts";

/** Module is one module of the bundled Worker. */
export interface Module {
  type: "ESModule" | "Text";
  path: string;
  contents: string;
}

/** bundled lists the bundle's modules with their contents: the entry, and the page wrangler keeps as a text module. */
export async function bundled(outdir: string) {
  // The entry must come first: Miniflare treats the first module as the main one, and readdir's order varies.
  const names = (await readdir(outdir)).filter((name) => name.endsWith(".html")).toSorted();
  names.unshift("index.js");
  return Promise.all(
    names.map(async (name): Promise<Module> => ({
      type: name.endsWith(".js") ? ("ESModule" as const) : ("Text" as const),
      path: join(outdir, name),
      contents: await readFile(join(outdir, name), "utf8"),
    })),
  );
}

/** SLOW_MS is how long the fake GitHub takes over what the first request starts. */
const SLOW_MS = 1_500;
const CLOUD = { ANTHROPIC_API_KEY: "sk-smoke", MANAGED_AGENT_ID: "agent_smoke", MANAGED_ENVIRONMENT_ID: "env_smoke" };

/** fakes answers GitHub and Anthropic, slowly for the repository read and the token renewal. */
function fakes(seen: string[], grant: { lives: number }) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.hostname === "api.anthropic.com") {
      const model = {
        id: "claude-sonnet-5-5",
        display_name: "Sonnet",
        type: "model",
        created_at: "2026-01-01T00:00:00Z",
      };
      return Response.json({ data: [model], has_more: false });
    }
    if (url.pathname === "/login/oauth/access_token") {
      const renewal = new URLSearchParams(await request.text()).get("grant_type") === "refresh_token";
      if (renewal) {
        seen.push("renewal");
        await Bun.sleep(SLOW_MS);
      }
      const expires = renewal ? 28_800 : grant.lives;
      return Response.json({ access_token: "t-ada", refresh_token: "r-ada", expires_in: expires });
    }
    if (url.pathname === "/repos/acme/app") {
      seen.push("repository");
      await Bun.sleep(SLOW_MS);
      return Response.json({ id: 1, full_name: "acme/app", created_at: null });
    }
    if (url.pathname === "/repos/acme/.github/contents/wboard.yml") return new Response("sources:\n  - search: x\n");
    if (url.pathname === "/user") return Response.json({ login: "ada", id: 7 });
    if (url.pathname === "/orgs/acme/members/ada") return new Response(null, { status: 204 });
    return new Response("not found", { status: 404 });
  };
}

// Wraps the real Worker so a request can be ended while what it began is still in flight, as a hang-up ends one in
// production. Miniflare does not pass a client's hang-up on.
const ENTRY = `
import worker from "./index.js";
export { BoardObject, PresenceObject } from "./index.js";
export default {
  fetch(request, env, ctx) {
    const work = worker.fetch(request, env, ctx);
    const ms = Number(request.headers.get("x-end-after"));
    if (!ms) return work;
    return Promise.race([work, new Promise((done) => setTimeout(() => done(new Response(null, { status: 599 })), ms))]);
  },
};
`;

/** driveOverlap checks that a request outlives the one that began what it needs. `options` are the smoke Worker's. */
export async function driveOverlap(outdir: string) {
  const modules = await bundled(outdir);
  const seen: string[] = [];
  const grant = { lives: 1 };
  const bindings = { ORGS: "acme", ...HOSTED_BINDINGS, ...CLOUD };
  const entry: Module = { type: "ESModule", path: join(outdir, "overlap.js"), contents: ENTRY };
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      cf: false,
      modules: [entry, ...modules],
      modulesRoot: outdir,
      compatibilityDate: "2026-12-01",
      bindings,
      durableObjects: {
        PRESENCE: { className: "PresenceObject", useSQLite: true },
        BOARDS: { className: "BoardObject", useSQLite: true },
      },
      outboundService: fakes(seen, grant),
    }),
  );
  try {
    const base = (await mf.ready).origin;
    const terms = `${base}/acme/api/start-terms?runner=cloud&harness=claude-sonnet-5-5&task=acme%2Fapp%237`;
    for (const [what, url, lives] of [
      // A sign-in that has expired by the time it is used, so the request must renew it.
      ["a token renewal", `${base}/acme/api/runners`, 1],
      ["a preview's repository read", terms, 28_800],
    ] as const) {
      grant.lives = lives;
      const cookie = await signIn(base);
      await Bun.sleep(1_100);
      const first = fetch(url, { headers: { cookie, "x-end-after": String(SLOW_MS / 3) } });
      await Bun.sleep(SLOW_MS / 5);
      const second = await fetch(url, { headers: { cookie }, signal: AbortSignal.timeout(20_000) });
      const body = await second.text();
      const ended = (await first).status;
      if (ended !== 599) throw new Error(`overlap: the first request was not ended: ${ended}`);
      // The renewal outlives the request that began it, so the next one gets its grant and the token is spent once.
      const renewals = seen.splice(0).filter((call) => call === "renewal").length;
      if (second.status !== 200 || renewals !== (lives === 1 ? 1 : 0) || /promise|compatibility/i.test(body))
        throw new Error(`overlap: after ${what} was ended the next request got ${second.status} ${body.slice(0, 300)}`);
    }
  } finally {
    await mf.dispose();
  }
}
