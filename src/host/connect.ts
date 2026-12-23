import { WebSocket } from "ws";
import {
  type HostStatus,
  isPong,
  LOST,
  parseRun,
  parseStatus,
  parseStop,
  type RunMessage,
  type StopMessage,
} from "@/presence/run-wire.ts";
import { Heartbeat } from "@/host/heartbeat.ts";
import type { OpenRuns } from "@/host/open-runs.ts";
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
  /**
   * onRun hears a review-loop run (#256); `report` sends the server the run's status, and `confirm` sends one and waits
   * for the server to answer (#388): false when it never did.
   */
  onRun?(
    message: RunMessage,
    report: (status: HostStatus) => void,
    confirm: (status: HostStatus) => Promise<boolean>,
  ): void;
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
  /** confirmMs is how long `confirm` waits for the server; see CONFIRM_MS. */
  confirmMs?: number;
  /** seen remembers the runs this host took; by default in memory only. */
  seen?: SeenRuns;
  /** open keeps the runs not yet ended, so a restarted host says they are lost (#536). */
  open?: OpenRuns;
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
  { pingMs = PING_MS, confirmMs, seen = new SeenRuns(), open: kept }: HostOptions = {},
): () => void {
  let stopped = false;
  let socket: WebSocket | undefined;
  // A status goes only after the hello is accepted: the server reads a host's first message as its hello.
  let registered = false;
  const beat = new Heartbeat(pingMs, confirmMs);
  const unsent = new Map<string, string>();
  const flush = () => {
    for (const [id, text] of unsent) {
      if (!registered || socket?.readyState !== WebSocket.OPEN) return;
      socket.send(text);
      unsent.delete(id);
      if (parseStatus(text)?.state === "ended") kept?.drop(id);
    }
  };
  const report = (status: HostStatus) => {
    const text = JSON.stringify(status);
    seen.note(status.id, text);
    unsent.set(status.id, text);
    flush();
  };
  for (const id of kept?.lost() ?? []) report({ type: "status", id, state: "ended", failed: true, reason: LOST });
  const take = (run: RunMessage) => {
    if (!seen.take(run.id)) {
      const last = seen.last(run.id);
      if (last) unsent.set(run.id, last);
      return flush();
    }
    kept?.add(run.id);
    report({ type: "status", id: run.id, state: "starting" });
    events.onRun?.(run, report, (status) => beat.confirm(status.id, JSON.stringify(status)));
  };
  const drop = (ws: WebSocket, reason: string) => {
    beat.stop();
    ws.onclose = null;
    ws.onmessage = null;
    ws.close();
    if (socket === ws) socket = undefined;
    events.onClosed(reason);
    if (!stopped) setTimeout(open, 5_000);
  };
  const open = () => {
    if (stopped) return;
    const headers = { authorization: `bearer ${token}`, "user-agent": "wboard" };
    const ws = new WebSocket(`${base.replace(/^http/, "ws")}/v1/runner`, { headers });
    socket = ws;
    registered = false;
    // A failed connect also closes the socket, which retries; the error event only needs a listener.
    ws.on("error", () => {});
    ws.onopen = () => ws.send(JSON.stringify(hello));
    ws.onmessage = (message) => {
      const text = String(message.data);
      if (isPong(text)) return beat.pong();
      const start = parseStart(text);
      if (start) return events.onStart(start);
      const run = parseRun(text);
      if (run) return take(run);
      const stop = parseStop(text);
      if (stop) return events.onStop?.(stop);
      const id = parseRegistered(text);
      if (!id) return;
      registered = true;
      events.onRegistered(id);
      flush();
      beat.start(
        (sent) => ws.send(sent),
        () => drop(ws, `no answer to a ping in ${pingMs / 1000}s`),
      );
    };
    ws.onclose = (event) => drop(ws, event.reason || `code ${event.code}`);
  };
  open();
  return () => ((stopped = true), beat.stop(), socket?.close());
}
