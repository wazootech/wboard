import { WebSocket } from "ws";
import {
  type HostStatus,
  isPong,
  parseRun,
  parseStop,
  PING_TEXT,
  type RunMessage,
  type StopMessage,
} from "@/presence/run-wire.ts";
import { SeenRuns } from "@/host/seen.ts";
import type { StartMessage } from "@/presence/runners.ts";

/** HostHello is what a host announces when it connects. */
export interface HostHello {
  machine: string;
  harnesses: string[];
  /** runs lists the harnesses this host can run headless for the review loop (#256). */
  runs?: string[];
  /** roles says this host delivers a factory role's instructions (#382); an older host would drop them. */
  roles?: true;
}

/** HostEvents are the callbacks a host connection reports to. */
export interface HostEvents {
  onRegistered(id: string): void;
  onStart(message: StartMessage): void;
  onClosed(reason: string): void;
  /** onRun hears a review-loop run (#256); `report` sends the server the run's status. */
  onRun?(message: RunMessage, report: (status: HostStatus) => void): void;
  onStop?(message: StopMessage): void;
}

/** parseStart reads a start message, or undefined for anything else. */
export function parseStart(text: string): StartMessage | undefined {
  try {
    const value = JSON.parse(text) as Partial<StartMessage>;
    if (value.type !== "start" || typeof value.task !== "string" || typeof value.harness !== "string") return undefined;
    return { type: "start", task: value.task, harness: value.harness, by: String(value.by ?? "") };
  } catch {
    return undefined;
  }
}

/** parseRegistered reads the server's registration reply, or undefined for anything else. */
export function parseRegistered(text: string): string | undefined {
  try {
    const value = JSON.parse(text) as { type?: unknown; id?: unknown };
    return value.type === "registered" && typeof value.id === "string" ? value.id : undefined;
  } catch {
    return undefined;
  }
}

/** PING_MS is how often a host pings the server, and how long it waits for the answer before reconnecting (#259). */
export const PING_MS = 30_000;

/** HostOptions tune a host connection; tests shorten the ping and keep run IDs in memory. */
export interface HostOptions {
  pingMs?: number;
  /** seen remembers the runs this host took; by default in memory only. */
  seen?: SeenRuns;
}

/**
 * connectHost keeps a host connected to the server, reconnecting after 5 seconds, until stopped. A status reported
 * while disconnected is sent once the host is registered again, the latest per run. Once registered it pings every
 * `pingMs` and reconnects when a ping goes unanswered until the next, so a half-open socket is found in a minute. A run
 * ID it already has is not run again; it is answered with that run's latest status, if any. A run taken is reported
 * `starting` at once, before its preparation, so the server never takes a slow start for a lost send.
 */
export function connectHost(
  base: string,
  token: string,
  hello: HostHello,
  events: HostEvents,
  { pingMs = PING_MS, seen = new SeenRuns() }: HostOptions = {},
): () => void {
  let stopped = false;
  let socket: WebSocket | undefined;
  // A status goes only after the hello is accepted: the server reads a host's first message as its hello.
  let registered = false;
  let pinger: ReturnType<typeof setInterval> | undefined;
  const unsent = new Map<string, string>();
  const flush = () => {
    for (const [id, text] of unsent) {
      if (!registered || socket?.readyState !== WebSocket.OPEN) return;
      socket.send(text);
      unsent.delete(id);
    }
  };
  const report = (status: HostStatus) => {
    const text = JSON.stringify(status);
    seen.note(status.id, text);
    unsent.set(status.id, text);
    flush();
  };
  const take = (run: RunMessage) => {
    if (!seen.take(run.id)) {
      const last = seen.last(run.id);
      if (last) unsent.set(run.id, last);
      return flush();
    }
    report({ type: "status", id: run.id, state: "starting" });
    events.onRun?.(run, report);
  };
  const drop = (ws: WebSocket, reason: string) => {
    clearInterval(pinger);
    ws.onclose = null;
    ws.onmessage = null;
    ws.close();
    if (socket === ws) socket = undefined;
    events.onClosed(reason);
    if (!stopped) setTimeout(open, 5_000);
  };
  const ping = (ws: WebSocket) => {
    let answered = true;
    clearInterval(pinger);
    pinger = setInterval(() => {
      if (!answered) return drop(ws, `no answer to a ping in ${pingMs / 1000}s`);
      answered = false;
      ws.send(PING_TEXT);
    }, pingMs);
    return () => void (answered = true);
  };
  const open = () => {
    if (stopped) return;
    const headers = { authorization: `bearer ${token}`, "user-agent": "wboard" };
    const ws = new WebSocket(`${base.replace(/^http/, "ws")}/v1/runner`, { headers });
    socket = ws;
    registered = false;
    let pong = () => {};
    // A failed connect also closes the socket, which retries; the error event only needs a listener.
    ws.on("error", () => {});
    ws.onopen = () => ws.send(JSON.stringify(hello));
    ws.onmessage = (message) => {
      const text = String(message.data);
      if (isPong(text)) return pong();
      const start = parseStart(text);
      if (start) return events.onStart(start);
      const run = parseRun(text);
      if (run) return take(run);
      const stop = parseStop(text);
      if (stop) return events.onStop?.(stop);
      const id = parseRegistered(text);
      if (!id) return;
      registered = true;
      pong = ping(ws);
      events.onRegistered(id);
      flush();
    };
    ws.onclose = (event) => drop(ws, event.reason || `code ${event.code}`);
  };
  open();
  return () => ((stopped = true), clearInterval(pinger), socket?.close());
}
