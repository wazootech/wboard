import { knownModel } from "@/core/spend-models.ts";
import type { LinkedIdentityRef } from "@/core/scm/types.ts";

/** Payer is whose Anthropic key paid for a session: the org's, or the person's own. */
export type Payer = "org" | "personal";

/** isPayer tells whether a value names a payer. */
export const isPayer = (value: unknown): value is Payer => value === "org" || value === "personal";

/** Billing is what a host run proves about its payer (#397). `unknown` is its own answer, never read as another. */
export type Billing = "api_key" | "unknown";

/** RunFacts is what a run proved about itself. An absent field means unknown, as for older records and hosts. */
export interface RunFacts {
  billing?: Exclude<Billing, "unknown">;
  /** The model the agent says did the work, which may differ from the one asked for. */
  ranModel?: string;
}

/** runFacts reads the facts out of anything a host or a record gives, keeping only well-formed ones. */
export function runFacts(value: object): RunFacts {
  const { billing, ranModel } = value as Record<string, unknown>;
  return {
    ...(billing === "api_key" && { billing }),
    ...(typeof ranModel === "string" && knownModel(ranModel) && { ranModel }),
  };
}

/** provedDetail is the facts as the log names them: a key only for what a run proved, so others log as before. */
export const provedDetail = ({ billing, ranModel }: RunFacts) => ({
  ...(billing && { billing }),
  ...(ranModel && { ran_model: ranModel }),
});

/**
 * SessionSpend is what one coding session cost. It holds counts and a model name only, never transcript text.
 * Costs are at list price, not the billed amount.
 */
export interface SessionSpend extends RunFacts {
  /** The session's ID at its harness, such as a Managed Agents `sesn_…` ID. */
  session: string;
  /** Lower-case `owner/repo#123`. */
  task: string;
  /** The GitHub account ID of the person who started the session. */
  userId: number;
  login: string;
  /** Who spent it, as a provider-scoped account and its profile (#250). Stamped on new rows only: read `personOf`. */
  identity?: LinkedIdentityRef;
  payer: Payer;
  model: string;
  /** Where the session ran, such as `claude-managed`. */
  harness: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Seconds the session spent working. */
  activeSeconds: number;
  /** The cost so far at list price, in cents. */
  cents: number;
  /** The session's cap in cents. While it runs, the cap counts as spent, so parallel sessions cannot overshoot. */
  capCents?: number;
  startedAt: number;
  /** The delegation the run sat under (#268). Absent only on legacy rows. */
  delegation?: string;
  /** When the session ended; absent while it runs. */
  endedAt?: number;
  /** What the harness did not report: `usage` when it sent none, `cents` when it sent counts but no cost. Never zero (#195). */
  unknown?: "usage" | "cents";
  /** True for a run that predates delegations: no delegation authorized it, so a person reviews it (#267). */
  legacy?: true;
}

/** SpendLine is one session's spend as a card shows it. */
export type SpendLine = Omit<SessionSpend, "userId" | "identity" | "task">;

/** TaskSpend is the spend of every recorded session on one task. */
export interface TaskSpend {
  cents: number;
  sessions: SpendLine[];
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._:@#/-]{0,99}$/;
const COUNTS = [
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "cacheWriteTokens",
  "activeSeconds",
  "cents",
] as const;

const count = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
const UNKNOWN = ["usage", "cents"];
const name = (value: unknown): value is string => typeof value === "string" && NAME.test(value);

/** parseSpend checks a recorded session's shape, so only counts and short names are ever stored. */
export function parseSpend(value: unknown): SessionSpend | undefined {
  const record = (value ?? {}) as Record<string, unknown>;
  const {
    session,
    task,
    userId,
    login,
    payer,
    model,
    harness,
    capCents,
    startedAt,
    endedAt,
    unknown,
    legacy,
    delegation,
  } = record;
  if (![session, task, login, model, harness].every(name)) return undefined;
  if (payer !== "org" && payer !== "personal") return undefined;
  if (!count(userId) || !count(startedAt) || !COUNTS.every((key) => count(record[key]))) return undefined;
  if ((capCents !== undefined && !count(capCents)) || (endedAt !== undefined && !count(endedAt))) return undefined;
  if (delegation !== undefined && !name(delegation)) return undefined;
  if (unknown !== undefined && !UNKNOWN.includes(String(unknown))) return undefined;
  const counts = Object.fromEntries(COUNTS.map((key) => [key, record[key]])) as Record<(typeof COUNTS)[number], number>;
  return {
    session,
    task,
    userId,
    login,
    payer,
    model,
    harness,
    startedAt,
    capCents,
    endedAt,
    ...(unknown !== undefined && { unknown }),
    ...(delegation !== undefined && { delegation }),
    ...(legacy === true && { legacy }),
    ...runFacts(record),
    ...counts,
  } as SessionSpend;
}

/** groupByTask sums sessions per task, newest session first. */
export function groupByTask(sessions: SessionSpend[]): Map<string, TaskSpend> {
  const tasks = new Map<string, TaskSpend>();
  for (const { userId: _, identity: __, task, ...line } of sessions.toSorted((a, b) => b.startedAt - a.startedAt)) {
    const total = tasks.get(task) ?? { cents: 0, sessions: [] };
    total.cents += line.cents;
    total.sessions.push(line);
    tasks.set(task, total);
  }
  return tasks;
}
