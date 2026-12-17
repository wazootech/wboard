import type { Usage } from "@/backend/contract.ts";
import type { ReviewAction, ReviewRecord } from "@/backend/review-policy/record.ts";
import type { Transition } from "@/core/lifecycle.ts";
import type { SessionRecord } from "@/core/session.ts";

/** SessionUpdate is what a reading of a session can change: its state, usage, and when it was last heard from. */
export interface SessionUpdate {
  move?: Transition;
  usage?: Usage;
  url?: string;
  /** The backend's ID, once a reserved session has started there. Set once; later values are ignored. */
  nativeId?: string;
  meta?: SessionRecord["meta"];
  /** A reviewer's record with its verdict, once it gives one (#140). Ignored for a session that has ended. */
  review?: ReviewRecord;
  /** The pull request link a writer reported done with (#150). Set once, while the session is live. */
  done?: string;
  /** What wboard did with a reviewer's verdict (#158). Applied even once the reviewer ended, under its claim. */
  act?: ReviewAction;
  /** When the session's new GitHub token expires, once wboard rotated it (#183). Ignored once the session ended. */
  githubExpiresAt?: number;
}
