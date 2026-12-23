import type { VaultStorage } from "@/worker/vault.ts";

/** HostList names a list of run IDs kept per host: runs not yet reported on, or stopped runs not yet confirmed. */
export type HostList = "hostpending" | "hoststops";

/** Host is the login and machine a run was sent to. */
interface Host {
  login: string;
  machine: string;
}

const keyOf = (list: HostList, host: Host) => `${list}:${host.login}\n${host.machine}`;

/** listed reads one of a host's lists. */
export function listed(storage: VaultStorage, list: HostList, host: Host): string[] {
  return storage.get<string[]>(keyOf(list, host)) ?? [];
}

/** keepListed adds `id` to one of a host's lists, or takes it out, and drops an empty list. */
export function keepListed(storage: VaultStorage, list: HostList, host: Host, id: string, holds: boolean): void {
  const ids = listed(storage, list, host);
  if (ids.includes(id) === holds) return;
  const rest = holds ? [...ids, id] : ids.filter((other) => other !== id);
  if (rest.length > 0) storage.put(keyOf(list, host), rest);
  else storage.delete(keyOf(list, host));
}
