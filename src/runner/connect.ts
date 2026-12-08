import type { StartMessage } from "@/presence/runners.ts";

/** RunnerHello is what a runner announces when it connects. */
export interface RunnerHello {
  machine: string;
  harnesses: string[];
}

/** RunnerEvents are the callbacks a runner connection reports to. */
export interface RunnerEvents {
  onRegistered(id: string): void;
  onStart(message: StartMessage): void;
  onClosed(reason: string): void;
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

/** connectRunner keeps a runner connected to the server, reconnecting after 5 seconds, until stopped. */
export function connectRunner(base: string, token: string, hello: RunnerHello, events: RunnerEvents): () => void {
  let stopped = false;
  let socket: WebSocket | undefined;
  const open = () => {
    if (stopped) return;
    const headers = { authorization: `bearer ${token}`, "user-agent": "wboard" };
    socket = new WebSocket(`${base.replace(/^http/, "ws")}/v1/runner`, { headers });
    socket.onopen = () => socket?.send(JSON.stringify(hello));
    socket.onmessage = (message) => {
      const text = String(message.data);
      const start = parseStart(text);
      if (start) return events.onStart(start);
      const registered = parseRegistered(text);
      if (registered) events.onRegistered(registered);
    };
    socket.onclose = (event) => {
      events.onClosed(event.reason || `code ${event.code}`);
      setTimeout(open, 5_000);
    };
  };
  open();
  return () => ((stopped = true), socket?.close());
}
