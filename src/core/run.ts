import type { LinkedIdentityRef } from "@/core/scm/types.ts";
import type { AdapterMeta, Capabilities, Usage } from "@/backend/contract.ts";
import type { FixRecord, ReviewRecord } from "@/backend/review-policy/record.ts";
import type { AttemptRecord } from "@/core/attempt.ts";
import type { FactoryStamp } from "@/core/definition/types.ts";
import type { Cause, EndedBy, RunState } from "@/core/lifecycle.ts";
import type { Payer, RunFacts } from "@/core/spend.ts";

/** RunKind says who holds the run: wboard's cloud, a person's own host or machine, or a person by hand (#191). */
export type RunKind = "cloud" | "local" | "human";

/** FactoryRoleRef names the factory role a run was started as, at the commit it was read from. */
export interface FactoryRoleRef {
  /** name is the worker's directory name. */
  name: string;
  /** sha is the default branch commit the factory was read at. */
  sha: string;
  /** promptHash is the hash of the worker's instructions, LF-normalised. */
  promptHash: string;
}

/**
 * RunRecord is one run in the org's registry (#89). Unlike a lease, it outlives its task: releasing the task,
 * failing, or being replaced leaves the record and its provenance in place. It holds names and counts, never text.
 */
export interface RunRecord extends RunFacts {
  /** wboard's ID for the run. A lease held by the run carries it as its `session`. */
  id: string;
  /** The task it works on, lower-case `owner/repo#123`. */
  task: string;
  /** The GitHub account ID of the pilot, the person the run acts for. */
  userId: number;
  pilot: string;
  /** The adapter that runs it, such as `managed-agents`. */
  adapter: string;
  /** Who holds the run. Written on every new run; a record from before it reads through `readRun`. */
  kind: RunKind;
  /** The harness inside the backend, such as `claude`. */
  harness: string;
  model: string;
  payer: Payer;
  /** The run's attempts, oldest first. Written on every new run; a record from before it reads through `readRun`. */
  attempts: AttemptRecord[];
  /** The session's ID at its backend. */
  nativeId: string;
  /** A link to watch it, when the backend has one. */
  url?: string;
  /**
   * Who GitHub shows as acting for it: the pilot by default (#100). A login shown to people, never a key: nothing
   * matches a person or authorizes by it. A login can be renamed and taken by another account.
   */
  githubActor: string;
  state: RunState;
  endedBy?: EndedBy;
  /** Why it failed or was stopped, as a code (#195). */
  cause?: Cause;
  /** Why it ended or is blocked, in the backend's or wboard's words. */
  reason?: string;
  capabilities: Capabilities;
  usage?: Usage;
  /** The delegation that authorized the run (#192). Every new run has one; only `legacy` runs have none. */
  delegation?: string;
  /** The delegation's definition and envelope hashes, copied at reserve (#304). Old rows have none: not stamped. */
  definition?: { hash: string; envelope: string; factory?: FactoryStamp; noFactory?: true };
  /** The factory role the run was started as (#33); absent for a Start without one. Its model is the run's `model`. */
  factoryRole?: FactoryRoleRef;
  /** True for a run that predates delegations (#265): never backfilled, shown as pre-delegation, spawns no reviewer or fixer. */
  legacy?: boolean;
  /** The pilot's profile ID, stored beside the account ID in `userId` (#192). */
  profile?: string;
  /** The pilot as a provider-scoped account and its profile (#250). Stamped on new runs only: read it with `personOf`. */
  identity?: LinkedIdentityRef;
  /** The hard cap, in cents. */
  budgetCents: number;
  /** Repeating a start with this key returns this run instead of paying for another (#91). */
  intentKey: string;
  startedAt: number;
  /** The last time wboard heard from the run or its backend. */
  heartbeatAt: number;
  endedAt?: number;
  meta?: AdapterMeta;
  /** guessed marks, on a lookup's result only, a run that only a guess puts on the work item (#250). Never stored. */
  guessed?: true;
  /** review marks a reviewer run (#140): the pull request it reviews, the round, and its verdict once given. */
  review?: ReviewRecord;
  /** done is the pull request link a writer reported done with, so a review missed at its end can start later (#150). */
  done?: string;
  /** fixes marks a fixer run (#158): the pull request it fixes and the review round whose findings it was given. */
  fixes?: FixRecord;
  /**
   * retryOf is the run this writer retries: the latest ended writer under the same delegation (#301). A reviewer
   * restarted after its host never took it (#374) links to that review. Old rows have none.
   */
  retryOf?: string;
  /** githubExpiresAt is when the session's GitHub token expires, in ms, when wboard rotates it before then (#183). */
  githubExpiresAt?: number;
}
