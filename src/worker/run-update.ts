import { isFinal } from "@/core/lifecycle.ts";
import { type RunFacts, runFacts } from "@/core/spend.ts";
import type { Usage } from "@/backend/contract.ts";
import type { RecordingChange } from "@/backend/review-policy/recording.ts";
import type { Waiting } from "@/backend/review-policy/waiting.ts";
import type { ReviewAction, ReviewRecord } from "@/backend/review-policy/record.ts";
import type { Transition } from "@/core/lifecycle.ts";
import type { RunRecord } from "@/core/run.ts";

/** RunUpdate is what a reading of a run can change: its state, usage, and when it was last heard from. */
export interface RunUpdate extends RunFacts {
  move?: Transition;
  usage?: Usage;
  url?: string;
  /** The backend's ID, once a reserved session has started there. Set once; later values are ignored. */
  nativeId?: string;
  meta?: RunRecord["meta"];
  /** A reviewer's record with its verdict, once it gives one (#140). Ignored for a run that has ended. */
  review?: ReviewRecord;
  /** The pull request link a writer reported done with (#150). Set once, while the run is live. */
  done?: string;
  /** What wboard did with a reviewer's verdict (#158). Applied even once the reviewer ended, under its claim. */
  act?: ReviewAction;
  /** A gate decision that waits for checks (#140). Applied once the reviewer ended, only while nothing claimed it. */
  waiting?: Waiting;
  /** A step of saving the reviewer's verdict record (#326). Applied even once the reviewer ended, only while due. */
  recording?: RecordingChange;
  /** When the run's new GitHub token expires, once wboard rotated it (#183). Ignored once the run ended. */
  githubExpiresAt?: number;
}

/** liveReadings is a change's usage and what the run proved, taken only while the run is live. */
export const liveReadings = (record: RunRecord, { usage, ...change }: RunUpdate) =>
  isFinal(record.state) ? {} : { ...(usage && { usage }), ...runFacts(change) };
