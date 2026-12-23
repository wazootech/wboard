import type { NativeStatus, Usage } from "@/backend/contract.ts";
import type { HostStatus, RunMessage } from "@/presence/run-wire.ts";
import type { Quiet } from "@/worker/host-quiet.ts";

/** HostRunEntry is what the org keeps about one host run: where it was sent, and the latest status from there. */
export interface HostRunEntry {
  login: string;
  machine: string;
  /** lastAt is when the run was sent or last reported, in ms since the epoch. */
  lastAt: number;
  /** run is the message sent, kept until the host first reports so it can be sent again. Never prompt text. */
  run?: RunMessage;
  /** sentAt is when the run was last sent, in ms since the epoch. */
  sentAt?: number;
  /** again is true once the run was sent a second time for want of a status. */
  again?: boolean;
  /** quiet is the watch over a run silent for HOST_SILENT_MS while its host is connected (#536). */
  quiet?: Quiet;
  status?: Omit<HostStatus, "type" | "id">;
  /** dropped is true once the run was stopped before it ended, so a status that still comes is answered with a stop. */
  dropped?: true;
}

/** HostRunReading is a host run's state and usage as the adapter reads them. */
export interface HostRunReading {
  status: NativeStatus;
  usage?: Usage;
}
