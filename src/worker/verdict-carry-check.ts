import type { VerdictRecord } from "@/core/verdict/record.ts";

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** kept is true when a carry holds every reference the old record held, unchanged. It may add one the old record lacked. */
const kept = (r: VerdictRecord, old: VerdictRecord): boolean =>
  (["workItemRef", "changeRef"] as const).every((key) => old[key] === undefined || same(r[key], old[key]));

/** isFaithfulCarry is true when a carry is a receipt: old refs match the old record, new refs match this one, and the judgment is unchanged. */
export function isFaithfulCarry(r: VerdictRecord, old: VerdictRecord): boolean {
  const c = r.carry;
  if (!c) return true;
  return (
    c.oldHead === old.headSha &&
    c.oldBase === old.baseSha &&
    c.newHead === r.headSha &&
    c.newBase === r.baseSha &&
    r.status === old.status &&
    r.patchIdentity === old.patchIdentity &&
    same(r.findingTotals, old.findingTotals) &&
    same(r.verifier, old.verifier) &&
    kept(r, old)
  );
}
