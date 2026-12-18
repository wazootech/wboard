import { type HostStatus, parseRun, parseStop, type RunMessage, type StopMessage } from "@/presence/run-wire.ts";
import type { StartMessage } from "@/presence/runners.ts";

/** HostHello is what a host announces when it connects. */
export interface HostHello {
  machine: string;
  harnesses: string[];
  /** runs lists the harnesses this host can run headless for the review loop (#256). */
  runs?: string[];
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

/**
 * connectHost keeps a host connected to the server, reconnecting after 5 seconds, until stopped. A status reported
 * while disconnected is sent once the host is registered again, the latest per run.
 */
export function connectHost(base: string, token: string, hello: HostHello, events: HostEvents): () => void {
  let stopped = false;
  let socket: WebSocket | undefined;
  // A status goes only after the hello is accepted: the server reads a host's first message as its hello.
  let registered = false;
  const unsent = new Map<string, string>();
  const flush = () => {
    for (const [id, text] of unsent) {
      if (!registered || socket?.readyState !== WebSocket.OPEN) return;
      socket.send(text);
      unsent.delete(id);
    }
  };
  const report = (status: HostStatus) => {
    unsent.set(status.id, JSON.stringify(status));
    flush();
  };
  const open = () => {
    if (stopped) return;
    const headers = { authorization: `bearer ${token}`, "user-agent": "wboard" };
    socket = new WebSocket(`${base.replace(/^http/, "ws")}/v1/runner`, { headers });
    registered = false;
    socket.onopen = () => socket?.send(JSON.stringify(hello));
    socket.onmessage = (message) => {
      const text = String(message.data);
      const start = parseStart(text);
      if (start) return events.onStart(start);
      const run = parseRun(text);
      if (run) return events.onRun?.(run, report);
      const stop = parseStop(text);
      if (stop) return events.onStop?.(stop);
      const id = parseRegistered(text);
      if (!id) return;
      registered = true;
      events.onRegistered(id);
      flush();
    };
    socket.onclose = (event) => {
      events.onClosed(event.reason || `code ${event.code}`);
      setTimeout(open, 5_000);
    };
  };
  open();
  return () => ((stopped = true), socket?.close());
}
