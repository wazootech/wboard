import type { ProfileId } from "@/core/profile.ts";
import type { AgentProfileId, RunId } from "@/core/verdict/ids.ts";

/** ProducerKind says what made the verdict. Only reviewer_run is registered. */
export type ProducerKind = "reviewer_run" | "classifier" | "command" | "webhook" | "human";

/** Placement is where a run happened; the same strings as RunKind. */
export type Placement = "cloud" | "local" | "human";

/** Producer is who made the verdict. A non-run producer carries a null person, run and placement. */
export interface Producer {
  kind: ProducerKind;
  agentProfile: AgentProfileId;
  personProfile: ProfileId | null;
  runId: RunId | null;
  /** Lets the gate keep a host verdict advisory without a registry lookup. */
  placement: Placement | null;
  family: string;
  harness: string;
  /** Hash of the producer's raw output. */
  outputHash: string;
}

/** NON_RUN_KINDS are the producers that are no run, so they carry no person and no run. */
export const NON_RUN_KINDS: readonly ProducerKind[] = ["classifier", "command", "webhook"];
