import type { NativeState, RunRole, Usage } from "@/backend/contract.ts";
import { readReport, type SessionReport } from "@/backend/goal.ts";
import { type ReviewReport, SUMMARY_MAX } from "@/backend/review-policy/verdict.ts";
import { parseFindings, parseOutputHash } from "@/presence/run-wire-findings.ts";

/**
 * The host run wire (#256): the server asks a person's host to run one role headless, and the host reports back only
 * the run's state, what its last line said, and counts. Prompts are built on the host; transcripts never leave it.
 */

/** RunMessage asks a host to run one role. It carries structured fields only, never prompt text. */
export interface RunMessage {
  type: "run";
  /** id is the run's ID, which the host's status messages name. */
  id: string;
  task: string;
  harness: string;
  role: RunRole;
  model: string;
  budgetCents: number;
  /** by is the run's pilot, always the host's own login. */
  by: string;
  /** instructions names a factory role's worker file to deliver ahead of the prompt; absent for a run with no role. */
  instructions?: RoleInstructions;
}

/** RoleInstructions names the checked instructions of a factory role: never their text, which the host reads itself. */
export interface RoleInstructions {
  /** role is the worker's directory name. */
  role: string;
  /** commit is the factory commit the instructions are read at, a full SHA. */
  commit: string;
  /** hash is SHA-256 of the LF-normalised body of `workers/<role>/worker.md`. */
  hash: string;
}

/** StopMessage asks a host to end one run. */
export interface StopMessage {
  type: "stop";
  id: string;
}

/** HostStatus is one run's state as its host reports it: the last line's reading and counts, never text. */
export interface HostStatus {
  type: "status";
  id: string;
  state: NativeState;
  failed?: boolean;
  /** reason is why the run ended, at most REASON_MAX characters. */
  reason?: string;
  report?: SessionReport;
  review?: ReviewReport;
  /** blockers is the reviewer's own BLOCKERS count, read on the host for its log line; the server does not read it. */
  blockers?: number;
  usage?: Usage;
}

/** REASON_MAX caps a status reason, so it stays a line. */
export const REASON_MAX = 200;

/**
 * PING_TEXT is what a host sends to check its socket is alive (#259), and PONG_TEXT the server's answer. They are
 * exact strings, so a hibernating Durable Object can answer without waking.
 */
export const PING_TEXT = '{"type":"ping"}';
/** PONG_TEXT is the server's answer to PING_TEXT. */
export const PONG_TEXT = '{"type":"pong"}';

type Fields = Record<string, unknown>;
const STATES: readonly unknown[] = ["starting", "running", "idle", "paused", "ended"];
const VERDICTS: readonly unknown[] = ["merge", "iterate", "human"];
const COUNTS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "activeSeconds"] as const;

const parse = (text: string): Fields | undefined => {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : undefined;
  } catch {
    return undefined;
  }
};
const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

function role(value: unknown): RunRole | undefined {
  const r = (value ?? {}) as Fields;
  if (r.kind === "writer") return { kind: "writer" };
  if (!isText(r.pullRequest) || !isCount(r.round)) return undefined;
  const { pullRequest, round } = r;
  if (r.kind === "reviewer" && isCount(r.maxRounds))
    return { kind: "reviewer", pullRequest, round, maxRounds: r.maxRounds, ...(isText(r.head) && { head: r.head }) };
  if (r.kind !== "fixer" || !isText(r.reviewerRun)) return undefined;
  const summary = isText(r.summary) ? { summary: r.summary.slice(0, SUMMARY_MAX) } : {};
  return { kind: "fixer", pullRequest, round, reviewerRun: r.reviewerRun, ...summary };
}

/** instructionsOf reads the optional role fields: undefined when absent, null when present but malformed. */
function instructionsOf(value: unknown): RoleInstructions | null | undefined {
  if (value === undefined) return undefined;
  const { role: name, commit, hash } = (value ?? {}) as Fields;
  const ok = (v: unknown, pattern: RegExp) => typeof v === "string" && pattern.test(v);
  if (!ok(name, /^[a-z0-9][a-z0-9_-]{0,63}$/) || !ok(commit, /^[0-9a-f]{40}$/) || !ok(hash, /^[0-9a-f]{64}$/))
    return null;
  return { role: name as string, commit: commit as string, hash: hash as string };
}

/** parseRun reads a run message, or undefined for anything else. */
export function parseRun(text: string): RunMessage | undefined {
  const v = parse(text);
  const parsed = role(v?.role);
  if (v?.type !== "run" || !parsed || !isText(v.id) || !isText(v.task) || !isText(v.harness)) return undefined;
  if (!isText(v.model) || !isCount(v.budgetCents) || !isText(v.by)) return undefined;
  const { id, task, harness, model, budgetCents, by } = v;
  const given = instructionsOf(v.instructions);
  if (given === null) return undefined;
  return {
    type: "run",
    id,
    task,
    harness,
    role: parsed,
    model,
    budgetCents,
    by,
    ...(given && { instructions: given }),
  };
}

/** isPing says whether a socket message is a host's ping, however its JSON is spaced. */
export const isPing = (text: string): boolean => parse(text)?.type === "ping";

/** isPong says whether a socket message is the server's answer to a ping. */
export const isPong = (text: string): boolean => parse(text)?.type === "pong";

/** parseStop reads a stop message, or undefined for anything else. */
export function parseStop(text: string): StopMessage | undefined {
  const v = parse(text);
  return v?.type === "stop" && isText(v.id) ? { type: "stop", id: v.id } : undefined;
}

function usage(value: unknown): Usage | undefined {
  const u = (value ?? {}) as Fields;
  if (!COUNTS.every((key) => isCount(u[key]))) return undefined;
  const [inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, activeSeconds] = COUNTS.map((key) => u[key]);
  // A host run bills the person's own subscription, never API money, so its cost is recorded as zero (#256).
  return { ...({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, activeSeconds } as Usage), cents: 0 };
}

/**
 * parseStatus reads a host's status message, or undefined for anything else. A report is read again the way a last
 * line is, so a done report still needs a pull request link; a verdict must be one wboard knows; text is capped.
 */
export function parseStatus(text: string): HostStatus | undefined {
  const v = parse(text);
  if (v?.type !== "status" || !isText(v.id) || !STATES.includes(v.state)) return undefined;
  const r = (v.report ?? {}) as Fields;
  const report =
    typeof r.kind === "string" ? readReport(`WBOARD: ${r.kind.toUpperCase()} ${String(r.detail ?? "")}`) : undefined;
  const w = (v.review ?? {}) as Fields;
  const summary = typeof w.summary === "string" ? w.summary.slice(0, SUMMARY_MAX) : "";
  const [findings, outputHash] = [parseFindings(w.findings), parseOutputHash(w.outputHash)];
  const review = VERDICTS.includes(w.verdict)
    ? {
        verdict: w.verdict as ReviewReport["verdict"],
        summary,
        ...(findings && { findings }),
        ...(outputHash && { outputHash }),
      }
    : undefined;
  const counted = v.usage === undefined ? undefined : usage(v.usage);
  return {
    type: "status",
    id: v.id,
    state: v.state as NativeState,
    ...(v.failed === true && { failed: true }),
    ...(isText(v.reason) && { reason: v.reason.slice(0, REASON_MAX) }),
    ...(report && { report }),
    ...(review && { review }),
    ...(counted && { usage: counted }),
  };
}
