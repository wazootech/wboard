import { runFacts } from "@/core/spend.ts";
import type {
  AdapterMeta,
  BackendAdapter,
  Capabilities,
  NativeStatus,
  StartedSession,
  Usage,
} from "@/backend/contract.ts";
import type { RunMessage } from "@/presence/run-wire.ts";
import type { HostRunReading } from "@/worker/host-runs.ts";
import { Said } from "@/core/scm/transient.ts";

/**
 * The host adapter (#256): runs on a person's own machine, through their `wboard host`, as one more backend. The review
 * loop drives it as it drives the cloud; the host builds every prompt and keeps every transcript and finding itself.
 */

/** HOST_ADAPTER is the host adapter's ID, also the key of the run's place in its record's meta. */
export const HOST_ADAPTER = "host";

/** HostPlace is where a host run runs: whose host, which machine, and which harness. */
export interface HostPlace {
  login: string;
  machine: string;
  harness: string;
}

/** HostLink is how the adapter reaches the org's hosts. `send` throws when that host is not connected. */
export interface HostLink {
  send(place: HostPlace, run: RunMessage): Promise<void>;
  /** read throws an error whose `status` is 404 when there is no such run. */
  read(id: string): Promise<HostRunReading>;
  stop(id: string): Promise<void>;
  /** online says whether that login's host `machine` said hello after `since` (ms), so it is back (#374). */
  online?(place: HostPlace, since: number): Promise<boolean>;
}

const CAPABILITIES: Capabilities = {
  canPushMessage: false,
  canPollInbox: false,
  canInterrupt: false,
  canResume: false,
  reportsUsage: true,
  // A host run bills the person's own subscription, so its cost to wboard is reported as zero.
  reportsCost: true,
  deliveryLatencyMs: 0,
};

/** NO_USAGE is a host run's usage before its host reports any. */
const NO_USAGE: Usage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  activeSeconds: 0,
  cents: 0,
};

/** hostMeta is a record's meta for a run at `place`. */
export const hostMeta = (place: HostPlace): AdapterMeta => ({ [HOST_ADAPTER]: { ...place } });

/** hostPlace reads where a run ran from its record's meta, or undefined when it did not run on a host. */
export function hostPlace(meta: AdapterMeta | undefined): HostPlace | undefined {
  const { login, machine, harness } = meta?.[HOST_ADAPTER] ?? {};
  return login && machine && harness ? { login, machine, harness } : undefined;
}

/**
 * nativeOf reads a host status the way the loop reads a backend's. A headless run that ended blocked cannot be asked
 * anything more, so it reads as failed with the reason, and a person takes it from there.
 */
function nativeOf(status: NativeStatus): NativeStatus {
  if (status.state !== "ended" || status.report?.kind !== "blocked") return status;
  const reason = `blocked: ${status.report.detail}`.slice(0, 200);
  return { state: "ended", failed: true, reason, ...runFacts(status) };
}

/** hostAdapter is the backend for runs on people's hosts, reached through `link`. */
export function hostAdapter(link: HostLink): BackendAdapter {
  return {
    id: HOST_ADAPTER,
    capabilities: CAPABILITIES,
    async start(spec): Promise<StartedSession> {
      const place = hostPlace(spec.placedWith);
      if (!place) throw new Said("the run has no host to run on");
      const id = `hr_${crypto.randomUUID()}`;
      const role = spec.role ?? { kind: "writer" };
      const { task, model, budgetCents } = spec;
      const run: RunMessage = {
        type: "run",
        id,
        task,
        harness: place.harness,
        role,
        model,
        budgetCents,
        by: place.login,
        ...(spec.instructions && { instructions: spec.instructions }),
      };
      await link.send(place, run);
      return { nativeId: id, status: { state: "starting" }, meta: hostMeta(place) };
    },
    status: async (id) => nativeOf((await link.read(id)).status),
    usage: async (id) => (await link.read(id)).usage ?? NO_USAGE,
    stop: (id) => link.stop(id),
    reachable: async (meta, since) => {
      const place = hostPlace(meta);
      return place !== undefined && ((await link.online?.(place, since ?? 0)) ?? true);
    },
  };
}
