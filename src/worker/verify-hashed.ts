import { contentHashOf, sealFields } from "@/core/seal/hash.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import { verdictContentHash, verdictFields } from "@/core/verdict/hash.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { type Checked, type Keys, read, type Row } from "@/worker/verify-types.ts";

/** stray is true when a stored record has a field its hash does not cover, so it is not a shape a writer writes. */
function stray(stored: unknown, hashed: unknown): boolean {
  if (stored === null || typeof stored !== "object") return false;
  if (hashed === null || typeof hashed !== "object") return true;
  const under = hashed as Row;
  if (Array.isArray(stored)) return stored.some((value, i) => stray(value, under[i]));
  return Object.entries(stored).some(([key, value]) => !(key in under) || stray(value, under[key]));
}

/** checkVerdict recomputes a stored verdict's content hash and ID, and compares its org, as its store did. */
export function checkVerdict(row: Row, { org }: Keys): Checked {
  const record = read<VerdictRecord>(row);
  const hash = verdictContentHash(record);
  const shape = !stray(record, { ...(verdictFields(record) as object), id: null });
  const named = record.id === `vrd_${hash}` && record.id === row.id;
  const ok = shape && hash === row.content_hash && named && record.org === org;
  return { ok, refs: record.workItemRef !== undefined || record.changeRef !== undefined };
}

/** checkSeal recomputes a stored seal's content hash, and compares its org, as its store did. */
export function checkSeal(row: Row, { org }: Keys): Checked {
  const record = read<CheckpointSeal>(row);
  const hash = contentHashOf(record);
  // A scope's `baselineRef` is audit only, so it is stored and not hashed.
  const fields = sealFields(record);
  const scopes = fields.scopes.map((scope) => ({ ...scope, baselineRef: null }));
  const shape = !stray(record, { ...fields, scopes, id: null, contentHash: null });
  const hashed = hash === record.contentHash && hash === row.content_hash;
  const ok = shape && hashed && record.id === row.id && record.org === org;
  return { ok, refs: record.scopes.some((scope) => scope.repositoryRef !== undefined) };
}
