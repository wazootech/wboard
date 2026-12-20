import { pullIn } from "@/backend/review-policy/pull.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { NOTES_UNKNOWN } from "@/core/verdict/reviewer-status.ts";
import type { VerdictStatus } from "@/core/verdict/types.ts";

/** CardRecord is what a card shows of a task's latest verdict record: labels and a grade, never finding text (#323). */
export interface CardRecord {
  status: VerdictStatus;
  /** grade is the highest evidence grade the verdict holds. */
  grade: number;
  /** sameFamily is true when the reviewer's model family is the writer's: a weaker check. */
  sameFamily: boolean | "unknown";
  /** provisional is true until the writer's checkpoint is settled. */
  provisional: boolean;
  /** advisory is true for a verdict from a person's host, which has no merge credential: a person merges. */
  advisory: boolean;
  /** notesUnknown is true for a MERGE from an older host that sent no findings data. */
  notesUnknown: boolean;
}

/** verdictPull is the `owner/repo#n` a verdict names a pull request by, or undefined for a link outside the task's repo. */
export function verdictPull(task: string, link: string): string | undefined {
  const pull = pullIn(task, link);
  return pull === undefined ? undefined : `${task.split("#")[0]}#${pull}`;
}

/** cardRecord reduces a verdict record to what the card shows. */
export function cardRecord(record: VerdictRecord, provisional: boolean): CardRecord {
  return {
    status: record.status,
    grade: Math.max(0, ...record.evidence.map((e) => e.grade)),
    sameFamily: record.sameFamily,
    provisional,
    advisory: record.verifier.placement === "local",
    notesUnknown: record.checks.some((c) => c.name === NOTES_UNKNOWN),
  };
}
