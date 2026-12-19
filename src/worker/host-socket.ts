import type { HubSocket, SocketTag } from "@/worker/hub.ts";

/**
 * A host that reconnects can leave its old socket half-open in the Durable Object's list, and that list's order is not
 * guaranteed (#281). So a host run goes to the socket whose hello was accepted last, and an accepted hello closes the
 * host's older sockets.
 */

/** RunnerTag is the tag of a registered host's socket. */
type RunnerTag = Extract<SocketTag, { kind: "runner" }>;

const hostOf = (socket: HubSocket, login: string, machine: string): RunnerTag | undefined => {
  const tag = socket.tag();
  return tag?.kind === "runner" && tag.login === login && tag.runner?.machine === machine ? tag : undefined;
};

/** hostSocket finds the socket of `login`'s host `machine` whose hello was accepted last. */
export function hostSocket(sockets: HubSocket[], login: string, machine: string): HubSocket | undefined {
  let newest: { socket: HubSocket; at: number } | undefined;
  for (const socket of sockets) {
    const tag = hostOf(socket, login, machine);
    if (!tag) continue;
    const at = tag.registeredAt ?? 0;
    // Ties keep the later socket, as the list order did before registrations were stamped.
    if (!newest || at >= newest.at) newest = { socket, at };
  }
  return newest?.socket;
}

/**
 * closeOlder closes every other socket of the same login and machine as `current`, and forgets its registration with
 * `forget`, so no run is sent to a connection the host has left.
 */
export function closeOlder(sockets: HubSocket[], current: HubSocket, forget: (id: string) => void): void {
  const tag = current.tag();
  if (tag?.kind !== "runner" || !tag.runner) return;
  const id = tag.runner.id;
  for (const socket of sockets) {
    // The Durable Object wraps each socket anew when it lists them, so the current one is known by its registration.
    const old = hostOf(socket, tag.login, tag.runner.machine);
    if (!old || old.runner?.id === id) continue;
    if (old.runner) forget(old.runner.id);
    try {
      socket.close(1000, "replaced by a newer connection");
    } catch {
      // A socket that is already gone cannot be closed; it is forgotten all the same.
    }
  }
}
