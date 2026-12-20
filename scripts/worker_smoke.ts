/**
 * worker_smoke.ts bundles the Worker with Wrangler (a dry run, no upload) and runs it in Miniflare, on this machine
 * only. A fake GitHub answers the token check, so nothing leaves the machine. It then drives the real presence client
 * and host connection through the Worker and its Durable Object.
 *
 * Run with `bun run worker:smoke` from the repository root.
 */

import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { createPresenceClient } from "@/presence/client.ts";
import type { PresenceEvent } from "@/presence/types.ts";
import { connectHost } from "@/host/connect.ts";
import { driveHosted, fakeOAuth, HOSTED_BINDINGS } from "./smoke_hosted.ts";
import { driveOrphan } from "./smoke_orphan.ts";
import { driveEvents } from "./smoke_events.ts";
import { driveHostRuns, within } from "./smoke_host_runs.ts";
import { driveMcp } from "./smoke_mcp.ts";
import { driveMessageApi, driveMessages } from "./smoke_messages.ts";
import { driveSessionToken } from "./smoke_session_token.ts";
import { driveWriteRuns } from "./smoke_write_runs.ts";

const LOGINS: Record<string, string> = { "t-ada": "ada", "t-bob": "bob" };

/** fakeGitHub answers the two calls githubVerifier makes: who a token is, and whether that login is in acme. */
function fakeGitHub(request: Request): Response {
  const url = new URL(request.url);
  const oauth = fakeOAuth(url);
  if (oauth) return oauth;
  const token = /^bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
  if (url.hostname !== "api.github.com") return new Response("offline", { status: 502 });
  if (url.pathname === "/user" && !LOGINS[token]) return new Response(null, { status: 401 });
  if (url.pathname === "/user") return Response.json({ login: LOGINS[token], id: token === "t-bob" ? 8 : 7 });
  const member = /^\/orgs\/acme\/members\/([^/]+)$/.exec(url.pathname)?.[1];
  return new Response(null, { status: member && Object.values(LOGINS).includes(member) ? 204 : 404 });
}

async function bundle(outdir: string): Promise<void> {
  const env = { ...process.env, WRANGLER_SEND_METRICS: "false" };
  const argv = ["bunx", "wrangler", "deploy", "--dry-run", "--outdir", outdir];
  const child = Bun.spawn(argv, { env, stdout: "ignore", stderr: "inherit" });
  if ((await child.exited) !== 0) throw new Error("wrangler deploy --dry-run failed");
}

/** bundled lists the bundle's modules with their contents: the entry, and the page wrangler keeps as a text module. */
async function bundled(outdir: string) {
  // The entry must come first: Miniflare treats the first module as the main one, and readdir's order varies.
  const names = (await readdir(outdir)).filter((name) => name.endsWith(".html")).toSorted();
  names.unshift("index.js");
  return Promise.all(
    names.map(async (name) => ({
      type: name.endsWith(".js") ? ("ESModule" as const) : ("Text" as const),
      path: join(outdir, name),
      contents: await readFile(join(outdir, name), "utf8"),
    })),
  );
}

async function drive(base: string): Promise<void> {
  const ada = createPresenceClient(base, "t-ada");
  const bob = createPresenceClient(base, "t-bob");
  if ((await ada.whoami()).login !== "ada") throw new Error("whoami did not return ada");
  const events: PresenceEvent[] = [];
  const snapshot = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const stopWatch = bob.watch((event) => {
    events.push(event);
    if (event.type === "snapshot") snapshot.resolve();
    if (event.type === "release") released.resolve();
  });
  await within(snapshot.promise, "snapshot");
  await ada.put({ task: "acme/app#7", session: "s1", harness: "codex", activity: "claimed", note: "smoke" });
  if ((await bob.list()).length !== 1) throw new Error("bob does not see ada's claim");
  const registered = Promise.withResolvers<string>();
  const started = Promise.withResolvers<string>();
  const stopHost = connectHost(
    base,
    "t-ada",
    { machine: "smoke", harnesses: ["codex"] },
    {
      onRegistered: (id) => registered.resolve(id),
      onStart: (message) => started.resolve(message.task),
      onClosed: () => {},
    },
  );
  const hostId = await within(registered.promise, "host registration");
  await ada.start({ runner: hostId, task: "acme/app#8", harness: "codex" });
  if ((await within(started.promise, "start")) !== "acme/app#8") throw new Error("host got the wrong task");
  await ada.release("acme/app#7");
  await within(released.promise, "release event");
  stopHost();
  stopWatch();
  const order = events.map((event) => event.type).join(",");
  if (order !== "snapshot,put,release") throw new Error(`unexpected events: ${order}`);
}

/** driveSpend records a session's spend in the org's PresenceObject, whose SQLite storage only Miniflare has. */
async function driveSpend(mf: Miniflare): Promise<void> {
  const namespace = await mf.getDurableObjectNamespace("PRESENCE");
  const stub = namespace.get(namespace.idFromName("acme"));
  const url = "https://presence.internal/internal/spend/sessions";
  const record = { session: "sesn_smoke", task: "acme/app#7", userId: 7, login: "ada", payer: "org" };
  const counts = { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, activeSeconds: 3 };
  const body = JSON.stringify({ ...record, ...counts, model: "m", harness: "h", cents: 42, startedAt: Date.now() });
  const put = await stub.fetch(url, { method: "PUT", body });
  if (put.status !== 204) throw new Error(`recording spend got HTTP ${put.status}`);
  const tasks = ((await (await stub.fetch(url)).json()) as { data: Record<string, { cents: number }> }).data;
  if (tasks["acme/app#7"]?.cents !== 42) throw new Error("the recorded spend did not read back");
}

/** driveSeals reads the seals route on real Durable Object SQLite, so its table, triggers and json_each query run. */
async function driveSeals(mf: Miniflare): Promise<void> {
  const namespace = await mf.getDurableObjectNamespace("PRESENCE");
  const stub = namespace.get(namespace.idFromName("acme"));
  const base = "https://presence.internal/internal/seals/";
  const rebuilt = await stub.fetch(`${base}?rebuild`);
  if (rebuilt.status !== 200 || JSON.stringify(await rebuilt.json()) !== "{}") throw new Error("seal rebuild failed");
  const run = await stub.fetch(`${base}?run=ws_none`);
  if (run.status !== 200 || JSON.stringify(await run.json()) !== "[]") throw new Error("seal read failed");
  const post = await stub.fetch(base, { method: "POST", body: "{}" });
  if (post.status !== 409) throw new Error(`a bad seal got HTTP ${post.status}`);
}

const outdir = await mkdtemp(join(tmpdir(), "wboard-worker-"));
let mf: Miniflare | undefined;
try {
  await bundle(outdir);
  // cf: false keeps Miniflare from fetching a real request.cf object from Cloudflare. The script is passed inline
  // because this Miniflare beta fails to start from a Windows scriptPath.
  const options = convertV4MiniflareOptions({
    cf: false,
    modules: await bundled(outdir),
    modulesRoot: outdir,
    compatibilityDate: "2026-12-01",
    bindings: { ORGS: "acme", ...HOSTED_BINDINGS },
    durableObjects: {
      PRESENCE: { className: "PresenceObject", useSQLite: true },
      BOARDS: { className: "BoardObject", useSQLite: true },
    },
    outboundService: fakeGitHub,
  });
  mf = new Miniflare(options);
  const url = await mf.ready;
  await drive(new URL("acme", url).toString());
  await driveHostRuns(mf, new URL("acme", url).toString());
  await driveHosted(url.origin, within);
  await driveMcp(url.origin);
  await driveSpend(mf);
  await driveSeals(mf);
  await driveEvents(mf, HOSTED_BINDINGS.SESSION_SECRET);
  await driveWriteRuns(mf, HOSTED_BINDINGS.SESSION_SECRET);
  await driveOrphan(outdir);
  await driveMessages(mf, url.origin);
  await driveMessageApi(new URL("acme", url).toString());
  await driveSessionToken(mf, url.origin, HOSTED_BINDINGS.SESSION_SECRET);
  const outside = await fetch(new URL("other/v1/presence", url));
  if (outside.status !== 404) throw new Error(`an unlisted org got HTTP ${outside.status}`);
  console.log(
    "OK: the Worker served claims, events, a host start, a host run sent again, spend, messages, the message API, a session token, the signed-in dashboard, and MCP in Miniflare",
  );
} catch (caught) {
  console.error(caught);
  process.exitCode = 1;
} finally {
  await mf?.dispose();
  await rm(outdir, { recursive: true, force: true });
}
