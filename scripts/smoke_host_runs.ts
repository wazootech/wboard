import type { Miniflare } from "miniflare";
import { connectHost } from "@/host/connect.ts";
import { PING_TEXT, PONG_TEXT, type RunMessage } from "@/presence/run-wire.ts";

const SEND = "https://presence.internal/internal/host-runs/send";
const HELLO = JSON.stringify({ machine: "lossy", harnesses: ["codex"], runs: ["codex"] });

/** within races a promise against a 10-second timeout, naming what timed out. */
export function within<T>(promise: Promise<T>, what: string): Promise<T> {
  const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`timed out: ${what}`)), 10_000));
  return Promise.race([promise, timeout]);
}

/** next resolves with the next message a socket gets. */
const next = (ws: WebSocket) =>
  new Promise<string>((resolve) =>
    ws.addEventListener("message", (event) => resolve(String(event.data)), { once: true }),
  );

/**
 * driveHostRuns checks #259 in the real Durable Object: a host's ping gets a pong, and a run sent to a socket that
 * drops it reaches the host when it registers again.
 */
export async function driveHostRuns(mf: Miniflare, base: string): Promise<void> {
  const ws = new WebSocket(`${base.replace(/^http/, "ws")}/v1/runner`, { headers: { authorization: "bearer t-ada" } });
  await within(new Promise((resolve) => ws.addEventListener("open", resolve, { once: true })), "lossy host open");
  const registered = next(ws);
  ws.send(HELLO);
  await within(registered, "lossy host registration");
  const pong = next(ws);
  ws.send(PING_TEXT);
  if ((await within(pong, "pong")) !== PONG_TEXT) throw new Error("a ping got no pong");
  const run: RunMessage = {
    type: "run",
    id: "hr_smoke",
    task: "acme/app#9",
    harness: "codex",
    role: { kind: "writer" },
    model: "m",
    budgetCents: 1,
    by: "ada",
  };
  const namespace = await mf.getDurableObjectNamespace("PRESENCE");
  const stub = namespace.get(namespace.idFromName("acme"));
  const body = JSON.stringify({ login: "ada", machine: "lossy", run });
  const sent = await stub.fetch(SEND, { method: "POST", body, headers: { "x-wboard-org": "acme" } });
  if (sent.status !== 202) throw new Error(`sending a host run got HTTP ${sent.status}`);
  // The lossy host drops the run and its socket; the next connection must get the run.
  ws.close();
  const got = Promise.withResolvers<string>();
  const stop = connectHost(
    base,
    "t-ada",
    { machine: "lossy", harnesses: ["codex"], runs: ["codex"] },
    { onRegistered: () => {}, onStart: () => {}, onClosed: () => {}, onRun: (message) => got.resolve(message.id) },
  );
  try {
    if ((await within(got.promise, "run sent again")) !== run.id) throw new Error("the host got the wrong run");
  } finally {
    stop();
  }
}
