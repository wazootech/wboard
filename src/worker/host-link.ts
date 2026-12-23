import { Said } from "@/core/scm/transient.ts";
import type { HostLink } from "@/backend/host-adapter.ts";
import type { HostRunReading } from "@/worker/host-runs.ts";
import { HOST_RUNS_PATH } from "@/worker/host-runs-route.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";

const BASE = "https://presence.internal";

/** HostLinkError is a refused host-run request, with the HTTP status the org's Durable Object answered. */
export class HostLinkError extends Said {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** hostLinkFor reaches one org's hosts through its PresenceObject, which only the Worker can call. */
export function hostLinkFor(org: string, presence: PresenceStub): HostLink {
  const call = async (method: string, path: string, body?: unknown) => {
    const request = new Request(`${BASE}${HOST_RUNS_PATH}${path}`, {
      method,
      body: body === undefined ? null : JSON.stringify(body),
    });
    request.headers.set(ORG_HEADER, org);
    const response = await presence.fetch(request);
    if (response.ok) return response;
    const { error } = (await response.json().catch(() => ({}))) as { error?: string };
    throw new HostLinkError(error ?? `${method} ${path}: HTTP ${response.status}`, response.status);
  };
  return {
    send: async (place, run) => void (await call("POST", "send", { login: place.login, machine: place.machine, run })),
    read: async (id) => (await (await call("GET", encodeURIComponent(id))).json()) as HostRunReading,
    stop: async (id) => void (await call("POST", `${encodeURIComponent(id)}/stop`)),
    online: async (place, since) => {
      const query = new URLSearchParams({ login: place.login, machine: place.machine, since: String(since) });
      return ((await (await call("GET", `online?${query}`)).json()) as { online: boolean }).online;
    },
  };
}
