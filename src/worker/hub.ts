import type { ProfileId } from "@/core/profile.ts";
import type { Verify } from "@/presence/auth.ts";
import { authenticate, handlePresence, type RouterDeps } from "@/presence/router.ts";
import { RunnerRegistry, type RunnerInfo } from "@/presence/runners.ts";
import { acceptHello, registeredText, snapshotText, SOCKET_PATHS } from "@/presence/sockets.ts";
import { PresenceStore } from "@/presence/store.ts";
import { eventOnWire, type PresenceEvent, type PresenceRecord } from "@/presence/types.ts";

/**
 * SocketTag is what a hibernating socket remembers about itself: a watcher, or a host with its login and, once its
 * hello is accepted, its registration.
 */
export type SocketTag = { kind: "watch" } | { kind: "runner"; login: string; runner?: RunnerInfo };

/** HubSocket is one accepted WebSocket that may outlive the hub's memory. */
export interface HubSocket {
  send(text: string): void;
  close(code: number, reason: string): void;
  /** tag reads what the socket remembers, or undefined if it remembers nothing. */
  tag(): SocketTag | undefined;
  /** retag replaces what the socket remembers. */
  retag(tag: SocketTag): void;
}

/** Accepted is a socket the runtime just accepted and the response that completes the upgrade. */
export interface Accepted {
  socket: HubSocket;
  response: Response;
}

/** HubHost is what a presence hub needs from the runtime it runs in. */
export interface HubHost {
  /** sockets returns every open socket, including those accepted before the hub last left memory. */
  sockets(): HubSocket[];
  /** accept upgrades the current request to a socket that remembers `tag`. */
  accept(tag: SocketTag): Accepted;
  /** load returns the records saved by `save`, or none. */
  load(): PresenceRecord[];
  save(records: PresenceRecord[]): void;
  /** wakeAt asks for `alarm` to run at a time, or cancels it when undefined. */
  wakeAt(time: number | undefined): void;
  /** ended hears that a task's lease ended, and how, so the session registry can end its session too. */
  ended?(task: string, by: "release" | "lease-expiry"): void;
  /** checkedIn hears that a login claimed or renewed a task, so the board can tell its first session connected. */
  checkedIn?(login: string): void;
  /** profileOf names the profile of the account behind a token that just verified, to stamp the leases it claims. */
  profileOf?(token: string | undefined): Promise<ProfileId | undefined>;
}

/** RETRY_ENDING_MS is how long the hub waits before telling the registry again of a lease that lapsed. */
const RETRY_ENDING_MS = 30_000;

/**
 * PresenceHub serves one org's presence API on a runtime whose memory can be dropped between requests, as a hibernating
 * Durable Object's is. Records survive through `save` and `load`; hosts survive in their sockets' tags.
 */
export class PresenceHub {
  private readonly store: PresenceStore;
  /** The tasks whose lapsed lease the registry has not yet heard of, because its ending threw. */
  private readonly unended: string[] = [];
  private readonly runners = new RunnerRegistry(() => `r-${crypto.randomUUID()}`);

  constructor(
    private readonly host: HubHost,
    private readonly verify: Verify,
    private readonly now: () => number = Date.now,
  ) {
    this.store = new PresenceStore(now);
    this.store.load(host.load());
    for (const socket of host.sockets()) {
      const tag = socket.tag();
      if (tag?.kind === "runner" && tag.runner) {
        this.runners.add(tag.login, tag.runner, (text) => socket.send(text), tag.runner.id);
      }
    }
  }

  private readonly broadcast = (event: PresenceEvent): void => {
    const text = JSON.stringify(eventOnWire(event));
    for (const socket of this.host.sockets()) if (socket.tag()?.kind === "watch") socket.send(text);
  };

  /** fetch answers one HTTP request, or upgrades it to a watcher or host socket. */
  async fetch(request: Request): Promise<Response> {
    const kind = SOCKET_PATHS[new URL(request.url).pathname];
    if (!kind) return this.serve(request, this.verify);
    const login = await authenticate(request, this.verify);
    if (login instanceof Response) return login;
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected a WebSocket upgrade", { status: 426 });
    }
    const { socket, response } = this.host.accept(kind === "watch" ? { kind } : { kind, login });
    if (kind === "watch") socket.send(snapshotText(this.store));
    return response;
  }

  /**
   * fetchAs answers a presence request as `login`, which the Worker already verified, such as a cloud session's pilot
   * behind a session token, and the profile of the account the Worker verified. The caller decides which requests it
   * may make; this checks no token.
   */
  fetchAs(request: Request, login: string, profile?: ProfileId): Promise<Response> {
    const verify = async () => login;
    return this.serve(request, verify, async () => profile);
  }

  private async serve(
    request: Request,
    verify: Verify,
    profileOf: RouterDeps["profileOf"] = this.host.profileOf?.bind(this.host),
  ): Promise<Response> {
    const broadcast = (event: PresenceEvent) => {
      this.broadcast(event);
      if (event.type === "release") this.host.ended?.(event.task, "release");
      if (event.type === "put") this.host.checkedIn?.(event.record.login);
    };
    const deps: RouterDeps = { store: this.store, runners: this.runners, verify, broadcast, profileOf };
    const response = await handlePresence(request, deps);
    if (request.method === "PUT" || request.method === "DELETE") this.persist();
    return response;
  }

  /** held returns the leases held now, for the message API to tell who a session belongs to. */
  held(): PresenceRecord[] {
    return this.store.list();
  }

  /** message handles text from a socket. Only a host's first message, its hello, means anything. */
  message(socket: HubSocket, text: string): void {
    const tag = socket.tag();
    if (tag?.kind !== "runner" || tag.runner) return;
    const result = acceptHello(this.runners, tag.login, text, (message) => socket.send(message));
    if ("close" in result) return socket.close(1003, result.close);
    const runner = this.runners.list(tag.login).find((info) => info.id === result.id);
    socket.retag({ ...tag, runner });
    socket.send(registeredText(result.id));
  }

  /** close forgets a host whose socket closed. */
  close(socket: HubSocket): void {
    const tag = socket.tag();
    if (tag?.kind === "runner" && tag.runner) this.runners.remove(tag.runner.id);
  }

  /**
   * renewHeld renews the lease a session holds on a task, for the Worker's own sync of cloud sessions, which has no
   * person's token. It does nothing unless that session holds the task, so it can never take a task from anyone.
   */
  renewHeld(task: string, session: string): boolean {
    const held = this.store.list().find((record) => record.task === task && record.session === session);
    if (!held) return false;
    const result = this.store.put(held.login, held, held.profile);
    if (result.ok) this.broadcast({ type: "put", record: result.record });
    this.persist();
    return result.ok;
  }

  /** releaseHeld lets go of a task a session holds, when its sync sees it end. Like renewHeld, it touches no one else's. */
  releaseHeld(task: string, session: string): boolean {
    const held = this.store.list().find((record) => record.task === task && record.session === session);
    if (!held || this.store.release(held.login, task, held.profile) !== "released") return false;
    this.broadcast({ type: "release", task });
    this.host.ended?.(task, "release");
    this.persist();
    return true;
  }

  /** alarm drops lapsed leases, tells watchers, and asks to wake again for the next lease to lapse. */
  alarm(): void {
    const lapsed = this.store.expire();
    for (const task of lapsed) this.broadcast({ type: "release", task });
    // The lapse is saved before the registry hears of it: an ending that throws (a refused log append) must not leave
    // the lease dropped in memory but live in storage. The ending is retried at the next alarm.
    this.persist();
    const pending = this.unended.splice(0);
    for (const task of [...pending, ...lapsed]) {
      try {
        this.host.ended?.(task, "lease-expiry");
      } catch (error) {
        console.error("wboard lease end:", task, error instanceof Error ? error.message : String(error));
        this.unended.push(task);
      }
    }
    this.persist();
  }

  private persist(): void {
    const records = this.store.list();
    this.host.save(records);
    const next = records.length ? Math.min(...records.map((record) => record.expiresAt)) : undefined;
    const retry = this.unended.length ? this.now() + RETRY_ENDING_MS : undefined;
    this.host.wakeAt(next === undefined || retry === undefined ? (next ?? retry) : Math.min(next, retry));
  }
}
