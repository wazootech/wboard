import type { Actor } from "@/core/log/types.ts";
import type { EventLog } from "@/worker/event-log.ts";

/** FACTORY_REFUSAL_PATH is where the Worker records a refused factory Start. It is never routed from outside. */
export const FACTORY_REFUSAL_PATH = "/internal/events/factory-refusals";

/** FactoryRefusalRecord is what a refused Start leaves: where and at which commit, and section names only. */
export interface FactoryRefusalRecord {
  /** task: the work item the Start was for, `owner/repo#123`. */
  task: string;
  /** repo: the repository whose factory is refused. */
  repo: string;
  /** sha: the default branch commit the factory was read at. */
  sha: string;
  /** refused: the refused sections, names only. */
  refused: string[];
  /** ignored: the warned and ignored names. */
  ignored: string[];
  /** refusedTotal: how many sections were refused in all, when `refused` was cut short. */
  refusedTotal?: number;
  /** ignoredTotal: how many names were ignored in all, when `ignored` was cut short. */
  ignoredTotal?: number;
}

const SYSTEM: Actor = { kind: "system", profile_id: null, agent_profile_id: null };
const MAX = 200;
const UNSAFE = /[^A-Za-z0-9_.:/?-]/g;
const NAME_CHARS = 80;

/** joinNames joins names with commas, stopping before the log's text cap; the event's count says how many there were. */
export function joinNames(names: readonly string[]): string {
  let out = "";
  for (const name of names) {
    const next = out === "" ? name : `${out},${name}`;
    if (next.length > MAX) break;
    out = next;
  }
  return out;
}

/** safeName makes a name safe to store: odd characters become `_`, it is cut to the limit, and empty becomes `?`. */
const safeName = (name: string): string => name.replace(UNSAFE, "_").slice(0, NAME_CHARS) || "?";

const isNames = (list: unknown): list is string[] =>
  Array.isArray(list) && list.every((name) => typeof name === "string");

const valid = (r: Partial<FactoryRefusalRecord>): r is FactoryRefusalRecord =>
  typeof r.task === "string" &&
  typeof r.repo === "string" &&
  typeof r.sha === "string" &&
  /^[0-9a-f]{40}$/.test(r.sha) &&
  isNames(r.refused) &&
  isNames(r.ignored);

/** recordRefusal appends one `decision_recorded` event for a refused Start: names and a commit, never a file value. */
export function recordRefusal(log: EventLog, record: FactoryRefusalRecord, at: number): void {
  log.append({
    kind: "decision_recorded",
    actor: SYSTEM,
    subject: {
      work_item: record.task,
      run_id: null,
      attempt_id: null,
      delegation_id: null,
      message_id: null,
      verdict_id: null,
      checkpoint_id: null,
      target_run_id: null,
      supersedes_seq: null,
    },
    terminal_code: null,
    failure_reason: null,
    activity: null,
    definition_hash: null,
    observed_at: at,
    detail: {
      decision: "factory_refused",
      repository: record.repo,
      commit: record.sha,
      refused: joinNames(record.refused),
      refused_count: record.refusedTotal ?? record.refused.length,
      ignored: joinNames(record.ignored),
      ignored_count: record.ignoredTotal ?? record.ignored.length,
    },
    content_hashes: [],
    sensitive: null,
  });
}

/** handleFactoryRefusal answers `POST /internal/events/factory-refusals` by recording the refusal. */
export async function handleFactoryRefusal(request: Request, log: EventLog): Promise<Response> {
  if (request.method !== "POST") return Response.json({ error: "method not allowed" }, { status: 405 });
  const body = (await request.json().catch(() => ({}))) as Partial<FactoryRefusalRecord>;
  if (!valid(body)) return Response.json({ error: "a refusal names task, repo, commit and sections" }, { status: 400 });
  const total = Number.isInteger(body.refusedTotal) ? Math.max(body.refusedTotal ?? 0, body.refused.length) : undefined;
  const ignoredTotal = Number.isInteger(body.ignoredTotal)
    ? Math.max(body.ignoredTotal ?? 0, body.ignored.length)
    : undefined;
  const clean = { refused: body.refused.map(safeName), ignored: body.ignored.map(safeName) };
  recordRefusal(log, { ...body, ...clean, refusedTotal: total, ignoredTotal }, Date.now());
  return Response.json({ ok: true });
}
