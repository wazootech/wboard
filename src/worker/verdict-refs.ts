import { verdictContentHash } from "@/core/verdict/hash.ts";
import type { VerdictId } from "@/core/verdict/ids.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { changeRef, itemRef, nameMoved, namesKept, runRepoRef } from "@/worker/record-refs.ts";
import type { SpendSql } from "@/worker/spend.ts";

/**
 * referredVerdict is a new verdict with the references of its author's run, and the ID that goes with them. A carry
 * keeps what the verdict it repeats had, so it is left as it came.
 */
export function referredVerdict(sql: SpendSql, given: VerdictRecord): VerdictRecord {
  if (given.carry) return given;
  const { workItemRef: _item, changeRef: _change, ...plain } = given;
  const repo = runRepoRef(sql, given.authorRunId);
  const item = itemRef(repo, given.workItem);
  const change = changeRef(repo, given.pullRequest);
  const pairs = [
    ...(item ? [{ ref: item.repo, name: given.workItem }] : []),
    ...(change ? [{ ref: change.repo, name: given.pullRequest as string }] : []),
  ];
  const holds =
    pairs.length > 0 &&
    namesKept(sql, pairs, "verdict") &&
    !pairs.some(({ ref, name }) => nameMoved(sql, ref, name, "verdict"));
  const refs = holds ? { ...(item && { workItemRef: item }), ...(change && { changeRef: change }) } : {};
  const record: VerdictRecord = { ...plain, ...refs };
  return { ...record, id: `vrd_${verdictContentHash(record)}` as VerdictId };
}
