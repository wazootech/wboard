import type { VerdictRecord } from "@/core/verdict/record.ts";

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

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
    same(r.verifier, old.verifier)
  );
}
