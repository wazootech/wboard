import type { RunFacts } from "@/core/spend.ts";
import type { SessionReport } from "@/backend/goal.ts";
import type { ReviewReport } from "@/backend/review-policy/verdict.ts";

/**
 * The backend adapter contract (#88). A backend runs coding sessions somewhere other than a person's machine. wboard
 * speaks only this contract, so the board, presence, spend, and messaging never depend on one harness. Anything a
 * single backend needs lives in `meta`, under that adapter's ID.
 */

/** Capabilities says what an adapter can do, so wboard offers only what works and never fakes the rest. */
export interface Capabilities {
  /** Messages can be pushed into a running session. */
  canPushMessage: boolean;
  /** A session can poll wboard for messages, such as through its MCP tools. */
  canPollInbox: boolean;
  /** A running turn can be interrupted without ending the session. */
  canInterrupt: boolean;
  /** An idle or paused session can take new work with its history kept. */
  canResume: boolean;
  /** The adapter reports token counts and active time. */
  reportsUsage: boolean;
  /** The adapter reports a cost. When false, wboard computes cost from usage. */
  reportsCost: boolean;
  /** About how long a pushed message takes to reach the session, in ms. */
  deliveryLatencyMs: number;
}

/** AdapterMeta holds fields only one adapter understands, keyed by its adapter ID, so canonical records stay neutral. */
export type AdapterMeta = Record<string, Record<string, string>>;

/** GitHubAccess is the short-lived credential a session uses. The refresh token that renews it never leaves wboard. */
export interface GitHubAccess {
  token: string;
  /** When the token stops working, in ms since the epoch. */
  expiresAt?: number;
}

/** SessionTools is the wboard MCP server a session reports through, and the session's own token for it (#131). */
export interface SessionTools {
  url: string;
  /** A session-scoped `wbs_` token. A secret: it goes only into the session's vault. */
  token: string;
}

/**
 * RunRole is which part of the review loop a run plays (#256), as structured fields only, so a backend that builds its
 * own prompt, such as a person's host, can: a writer, a reviewer of one round, or a fixer answering one review.
 */
export type RunRole =
  | { kind: "writer" }
  | {
      kind: "reviewer";
      pullRequest: string;
      round: number;
      maxRounds: number;
      /** head is the commit wboard bound the review to; a reviewer that finds another head refuses. */
      head?: string;
    }
  | {
      kind: "fixer";
      pullRequest: string;
      round: number;
      /** reviewerRun is the reviewer's run ID at the same backend, whose findings the fixer answers. */
      reviewerRun: string;
      /** summary is the verdict's one-line summary, for a backend that no longer holds the findings. */
      summary?: string;
    };

/** StartSpec is everything an adapter needs to start one session on one task. */
export interface StartSpec {
  /** Lower-case `owner/repo#123`. */
  task: string;
  /** The goal the session works toward, with its "done when". Never step-by-step instructions. */
  goal: string;
  model: string;
  /** The hard spend cap for this session, in cents. */
  budgetCents: number;
  /** github is the session's GitHub credential. Without it the session gets none: no repository mount, no `gh` token. */
  github?: GitHubAccess;
  /** Lets an adapter refuse a duplicate start of the same intent. */
  idempotencyKey: string;
  /** tools gives the session the wboard tools; without it, the session can only report through its last line. */
  tools?: SessionTools;
  /** role is the run's part in the review loop. A backend that is given the goal may ignore it. */
  role?: RunRole;
  /** placedWith is the meta of the run this one follows, so a backend with many machines starts it on the same one. */
  placedWith?: AdapterMeta;
  /** instructions names the factory role's worker file for a host to deliver ahead of its prompt (#33); absent without a role. */
  instructions?: { role: string; commit: string; hash: string };
}

/** NativeState is where a session is, in terms every backend can report. Lifecycle states are derived from it. */
export type NativeState = "starting" | "running" | "idle" | "paused" | "ended";

/** NativeStatus is one reading of a session's state at its backend. */
export interface NativeStatus extends RunFacts {
  state: NativeState;
  /** Why the session is idle, paused, or ended, in the backend's words, such as `end_turn` or `budget_reached`. */
  reason?: string;
  /** True when the backend reports an error rather than a normal stop. */
  failed?: boolean;
  /** What the session's last line reported, when it ended its turn with one. */
  report?: SessionReport;
  /** What a reviewer's last line decided (#140), when it ended its turn with a verdict. */
  review?: ReviewReport;
  /** Why a last message would be refused as a review; only a reviewer's reading uses it (#170). */
  refused?: string;
}

/** Usage is what a session has used so far. It holds counts only, never text. */
export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  activeSeconds: number;
  /** The cost at list price in cents, when the adapter reports one. */
  cents?: number;
}

/** StartedSession is the backend's handle on a new session. */
export interface StartedSession {
  /** The session's ID at its backend. */
  nativeId: string;
  /** A link a person can open to watch the session, when the backend has one. */
  url?: string;
  status: NativeStatus;
  meta?: AdapterMeta;
}

/**
 * BackendAdapter is one backend, bound to the account that pays for its sessions. An operation the capabilities rule
 * out may be absent.
 */
export interface BackendAdapter {
  /** A stable ID such as `managed-agents`, also the key of this adapter's `meta`. */
  readonly id: string;
  readonly capabilities: Capabilities;
  start(spec: StartSpec): Promise<StartedSession>;
  status(nativeId: string): Promise<NativeStatus>;
  /** Pushes a message into the session. Present when `canPushMessage`. */
  send?(nativeId: string, text: string): Promise<void>;
  /** Interrupts the running turn. Present when `canInterrupt`. */
  interrupt?(nativeId: string): Promise<void>;
  /** Ends the session for good. Every adapter can stop a session. */
  stop(nativeId: string): Promise<void>;
  /**
   * Says whether the run's place is back: it has answered since `since` (ms). Only a person's host has one (#374);
   * an open connection alone is no proof, as a sleeping computer's stays half-open.
   */
  reachable?(meta: AdapterMeta | undefined, since?: number): Promise<boolean>;
  /** Reports usage so far. Present when `reportsUsage`. */
  usage?(nativeId: string): Promise<Usage>;
  /**
   * Reads a reviewer's findings again, the text above its ITERATE verdict line, for a fixer (#158). wboard passes them
   * on and never stores them. Absent when the backend cannot.
   */
  findings?(nativeId: string): Promise<string | undefined>;
  /** Replaces the session's GitHub credential without restarting it, when the backend allows. */
  rotateGitHub?(nativeId: string, access: GitHubAccess): Promise<void>;
}
