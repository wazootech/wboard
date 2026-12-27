import type { ProfileId } from "@/core/profile.ts";
import type { Verify } from "@/presence/auth.ts";
import { authenticate, handlePresence, type RouterDeps } from "@/presence/router.ts";
import { RunnerRegistry } from "@/presence/runners.ts";
import { acceptHello, registeredText, snapshotText, SOCKET_PATHS } from "@/presence/sockets.ts";
import { closeOlder } from "@/worker/host-socket.ts";
import type { HubHost, HubSocket } from "@/worker/hub-host.ts";
import { lapsesOf, LeaseEndings } from "@/worker/lease-endings.ts";
import { PresenceStore } from "@/presence/store.ts";
import type { PresenceEvent, PresenceRecord } from "@/presence/types.ts";

export type { Accepted, HubHost, HubSocket } from "@/worker/hub-host.ts";
export type { SocketTag } from "@/worker/socket-tag.ts";

/**
 * PresenceHub serves one org's presence API on a runtime whose memory can be dropped between requests, as a hibernating
 * Durable Object's is. Records survive through `save` and `load`; hosts survive in their sockets' tags.
 */
export class PresenceHub {
  private readonly store: PresenceStore;
  private readonly endings = new LeaseEndings();
  private readonly runners = new RunnerRegistry(() => `r-${crypto.randomUUID()}`);

  constructor(
    private readonly host: HubHost,
    /** verify is the member check, which the object also uses for its own routes. */
    readonly verify: Verify,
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
    const text = JSON.stringify(event);
    for (const socket of this.host.sockets()) if (socket.tag()?.kind === "watch") socket.send(text);
  };

  private readonly left = (task: string): void => {
    this.broadcast({ type: "release", task });
    this.stillHeld(task);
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
    const broadcast = (event: PresenceEvent, run?: string) => {
      this.broadcast(event);
      if (event.type === "release") {
        this.stillHeld(event.task);
        this.host.ended?.(event.task, "release", run);
      }
      if (event.type === "put") this.host.checkedIn?.(event.record.login);
    };
    const deps: RouterDeps = {
      store: this.store,
      runners: this.runners,
      verify,
      broadcast,
      profileOf,
      repoOf: this.host.repoOf,
      left: this.left,
    };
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
    socket.retag({ ...tag, runner, registeredAt: this.now() });
    closeOlder(this.host.sockets(), socket, (id) => this.runners.remove(id));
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
    if (!held) return false;
    this.store.drop(held);
    this.broadcast({ type: "release", task });
    this.stillHeld(task);
    // Only the run that held it: another on this name keeps going.
    this.host.ended?.(task, "release", session);
    this.persist();
    return true;
  }

  /** alarm drops lapsed leases, tells watchers, and asks to wake again for the next lease to lapse. */
  alarm(): void {
    const lapsed = lapsesOf(this.store);
    for (const { task } of lapsed) this.left(task);
    // The lapse is saved before the registry hears of it: an ending that throws (a refused log append) must not leave
    // the lease dropped in memory but live in storage. The ending is retried at the next alarm.
    this.persist();
    this.endings.tell(this.host, lapsed);
    this.persist();
  }

  // Watchers drop a name on a release, so a lease another repository still holds under it is sent again.
  private stillHeld(task: string): void {
    for (const record of this.store.list()) if (record.task === task) this.broadcast({ type: "put", record });
  }

  private persist(): void {
    // Lapsed leases are saved until the alarm has told of them, and ask for it at once.
    const records = this.store.all();
    this.host.save(records);
    const next = records.length ? Math.min(...records.map((record) => record.expiresAt)) : undefined;
    this.host.wakeAt(this.endings.wakeAt(next, this.now()));
  }
}
