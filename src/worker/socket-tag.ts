import type { RunnerInfo } from "@/presence/runners.ts";

/**
 * SocketTag is what a hibernating socket remembers about itself: a watcher, or a host with its login and, once its
 * hello is accepted, its registration.
 */
export type SocketTag =
  | { kind: "watch" }
  /**
   * `registeredAt` is when the host's hello was accepted, so its newest connection wins (#281). `heardAt` is when
   * the host last sent anything, a ping included: proof the connection is live, not half-open.
   */
  | { kind: "runner"; login: string; runner?: RunnerInfo; registeredAt?: number; heardAt?: number };
