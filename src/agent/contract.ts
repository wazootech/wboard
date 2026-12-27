import type { Capabilities, RunRole, Usage } from "@/backend/contract.ts";
import type { Billing } from "@/core/spend.ts";

/**
 * The agent adapter (#396). A backend (#88) says where a run happens; an agent says which program does the work on a
 * host. wboard speaks only this contract about a run, and anything one program needs stays in its adapter.
 */

/** AgentCapabilities says what an adapter can promise about its runs, the first two in the backend contract's words. */
export type AgentCapabilities = Pick<Capabilities, "reportsUsage" | "reportsCost"> & {
  /** runsRoles is true when a factory role can run on it (#401). */
  runsRoles: boolean;
  /**
   * delivers is true when a run commits, pushes and opens its pull request itself. Otherwise it only edits files in
   * its worktree, and the host does the rest.
   */
  delivers: boolean;
};

/**
 * AgentUsage is a run's counts as its adapter reads them. `inputTokens` never includes cache reads or writes, so an
 * adapter whose program counts them in subtracts them. `outputTokens` includes reasoning tokens, which have no count of
 * their own. What a run costs is not a count: who paid decides that.
 */
export type AgentUsage = Omit<Usage, "activeSeconds" | "cents"> & {
  /** activeSeconds is set only when the program reports a duration; otherwise the host measures the run. */
  activeSeconds?: number;
};

/** AgentResult is what a headless run's stdout said. A field the program did not report is absent, never a guess. */
export interface AgentResult {
  /** text is the final message, empty when the output is spoiled. */
  text: string;
  /** failed is true when the run itself ended in an error. A warning the program printed on the way is not one. */
  failed?: boolean;
  /** reason is one line of the program's own error, safe to log. It is absent when the output reports none. */
  reason?: string;
  /**
   * spoiled is true for structured output that is cut off, mixed, or missing the event that ends it, even when every
   * line parses, so nothing in it can be trusted.
   */
  spoiled?: boolean;
  usage?: AgentUsage;
  /** listCents is what the run would cost at API list price. */
  listCents?: number;
  /** model is the model the program says did the work, never the one asked for. */
  model?: string;
  /** sessionId is the program's own ID for the run's session, as it would resume it. */
  sessionId?: string;
}

/** AgentStart is what a headless run is started with. */
export interface AgentStart {
  /** command is the person's `host.runs` entry for the harness. */
  command: string[];
  role: RunRole["kind"];
  prompt: string;
  cwd: string;
  task: string;
  /** model is always given: an adapter whose program's own default may be refused passes it even unasked. */
  model: string;
  /**
   * env is what the host adds to the program's environment for this run, so an adapter whose program filters what its
   * own commands get can keep it whole.
   */
  env?: Readonly<Record<string, string>>;
}

/** AgentCommand is the program to run for one AgentStart. */
export interface AgentCommand {
  argv: string[];
  /** input is written to stdin, which is then closed. Without it the program gets no stdin at all. */
  input?: string;
  /** env is more environment for this run. It never overrides what withholds a reviewer's credentials. */
  env?: Record<string, string>;
  /** emptyFolders names variables, such as `TEMP`, the host points at a new empty folder and removes after the run. */
  emptyFolders?: readonly string[];
}

/** AgentRun is a headless run that has ended: its command and what it printed. */
export interface AgentRun {
  command: string[];
  stdout: string;
}

/** HookPayload is a hook's JSON: a hook event on stdin, or a notification as the last argument. */
export type HookPayload = Record<string, unknown>;

/** AgentPresence is how a program's own sessions, not only its headless runs, reach the board. */
export interface AgentPresence {
  /** ownsClient says whether an MCP client's name, in lower case, is this program. */
  ownsClient?(name: string): boolean;
  /** sentHook says whether a `wboard hook` payload came from this program. */
  sentHook?(payload: HookPayload): boolean;
  /** takesHookOutput is true when the program reads what a hook prints, so unread messages can be told to it. */
  takesHookOutput?: boolean;
  /** sessionUrl is a link to watch the session a hook runs in, when there is one. */
  sessionUrl?(env: Record<string, string | undefined>): string | undefined;
  /** sessionEnv names the variables that tie a process to one session, which a started run must not inherit. */
  sessionEnv?: readonly string[];
}

/** AgentAdapter is one program that does the work of a run. */
export interface AgentAdapter {
  /** id is the harness name, as `host.runs` and a run name it. */
  readonly id: string;
  /** agent is the name the board shows for who acts, as in "claude via ada". */
  readonly agent: string;
  /** model is what a writer on a person's host runs on when no role names one. It must be one the program can run. */
  readonly model: string;
  readonly capabilities: AgentCapabilities;
  readonly presence: AgentPresence;
  startRun(start: AgentStart): AgentCommand;
  /** billing says who pays for a run. It answers `api_key` only when the run's own output proves it. */
  billing(run: AgentRun): Billing;
  /** readResult reads everything a headless run printed on stdout. */
  readResult(stdout: string): AgentResult;
  /**
   * progress says how far a run got, from its stdout so far. `started`: the agent has shown that it works, beyond
   * printing that it was launched. `finished`: the output holds the event that ends the run, failed or not, and nothing
   * after it. The host ends a run that never starts, or that outlives its end; without progress it does neither. It is
   * called each second that output arrived, and output can be tens of megabytes, so it must read only the end of it.
   * `started` only has to be right until it has been said once: the host remembers it. It should not throw.
   */
  progress?(stdout: string): "started" | "finished" | undefined;
}
