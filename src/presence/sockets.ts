import type { RunnerRegistry } from "@/presence/runners.ts";
import type { PresenceStore } from "@/presence/store.ts";
import { eventOnWire, type PresenceEvent } from "@/presence/types.ts";

/** SocketKind says what a WebSocket is for: a watcher of presence events, or a runner that takes starts. */
export type SocketKind = "watch" | "runner";

/** SOCKET_PATHS maps the WebSocket paths to their kind. Every other path is plain HTTP. */
export const SOCKET_PATHS: Readonly<Record<string, SocketKind>> = { "/v1/events": "watch", "/v1/runner": "runner" };

/** HelloResult is a registered runner's id, or the reason to close its socket. */
export type HelloResult = { id: string } | { close: string };

/** snapshotText is the first message a watcher gets: every live record. */
export function snapshotText(store: PresenceStore): string {
  return JSON.stringify(eventOnWire({ type: "snapshot", records: store.list() } satisfies PresenceEvent));
}

/** acceptHello registers a runner from its first message and returns its id, or why the socket should close. */
export function acceptHello(
  runners: RunnerRegistry,
  login: string,
  text: string,
  send: (message: string) => void,
): HelloResult {
  let hello: unknown;
  try {
    hello = JSON.parse(text);
  } catch {
    return { close: "expected a JSON hello" };
  }
  const id = runners.add(login, hello, send);
  return id ? { id } : { close: "malformed hello" };
}

/** registeredText is the reply a runner gets once its hello is accepted. */
export function registeredText(id: string): string {
  return JSON.stringify({ type: "registered", id });
}
