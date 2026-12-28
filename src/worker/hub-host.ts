import type { ProfileId } from "@/core/profile.ts";
import type { RouterDeps } from "@/presence/router.ts";
import type { PresenceRecord } from "@/presence/types.ts";
import type { SocketTag } from "@/worker/socket-tag.ts";

/** HubSocket is one accepted WebSocket that may outlive the hub's memory. */
export interface HubSocket {
  send(text: string): void;
  close(code: number, reason: string): void;
  /** tag reads what the socket remembers, or undefined if it remembers nothing. */
  tag(): SocketTag | undefined;
  /** retag replaces what the socket remembers. */
  retag(tag: SocketTag): void;
  /** pingedAt is when the runtime last answered this socket's ping, in ms, where the runtime answers pings. */
  pingedAt?(): number | undefined;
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
  /** ended hears that a task's lease ended, and how, so the run registry can end its run too. */
  ended?(task: string, by: "release" | "lease-expiry", run?: string): void;
  /** checkedIn hears that a login claimed or renewed a task, so the board can tell its first session connected. */
  checkedIn?(login: string): void;
  /** profileOf names the profile of the account behind a token that just verified, to stamp the leases it claims. */
  profileOf?(token: string | undefined): Promise<ProfileId | undefined>;
  /** repoOf names the repository of a session's run, to stamp the leases it claims (#250). */
  repoOf?: RouterDeps["repoOf"];
  /** isRun tells whether a session is a run wboard started, whose payer is already recorded (#156). */
  isRun?: RouterDeps["isRun"];
}
