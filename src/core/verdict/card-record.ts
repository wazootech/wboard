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
  /** producer is the agent profile that produced the verdict. */
  producer: string;
  /** bound is what the verdict was given on: a commit pair, the patch between them and the agent definition. */
  bound: { head: string; base: string; diff: string | null; definition: string | null };
  /** reviewerRunId is the reviewer run that holds the notes of a pass_with_notes. */
  reviewerRunId: string | null;
  /** notes says where a pass_with_notes keeps its notes: the reviewer run, or unavailable when that run is gone. */
  notes?: "run" | "unavailable";
  /** carriedFrom is the short head a carried verdict came from: the same patch, at a new head. */
  carriedFrom?: string;
  /** carriedTo is the head it was carried to, which is then the head the card's review holds at. */
  carriedTo?: string;
  /** stale is why the gate found this verdict no longer holds, when it did. */
  stale?: string;
}

/** verdictPull is the `owner/repo#n` a verdict names a pull request by, or undefined for a link outside the task's repo. */
export function verdictPull(task: string, link: string): string | undefined {
  const pull = pullIn(task, link);
  return pull === undefined ? undefined : `${task.split("#")[0]}#${pull}`;
}

/** cardRecord reduces a verdict record to what the card shows. */
export function cardRecord(record: VerdictRecord, provisional: boolean, runExists = true): CardRecord {
  return {
    status: record.status,
    grade: Math.max(0, ...record.evidence.map((e) => e.grade)),
    sameFamily: record.sameFamily,
    provisional,
    advisory: record.verifier.placement === "local",
    notesUnknown: record.checks.some((c) => c.name === NOTES_UNKNOWN),
    producer: record.verifier.agentProfile,
    bound: {
      head: record.headSha,
      base: record.baseSha,
      diff: record.patchIdentity,
      definition: record.definitionHash,
    },
    reviewerRunId: record.verifier.runId,
    ...(record.carry && { carriedFrom: record.carry.oldHead.slice(0, 7), carriedTo: record.carry.newHead }),
    ...(record.status === "pass_with_notes" && { notes: runExists ? ("run" as const) : ("unavailable" as const) }),
  };
}
