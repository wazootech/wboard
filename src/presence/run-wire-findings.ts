import { type FindingMeta, type FindingsReport, MAX_FINDINGS, PATH_MAX } from "@/core/verdict/finding-meta.ts";

const SEVERITIES: readonly unknown[] = ["blocking", "minor", "nit"];
const COUNT_MAX = 10_000;
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= COUNT_MAX;

function item(value: unknown): FindingMeta | undefined {
  const f = (value ?? {}) as Record<string, unknown>;
  if (!SEVERITIES.includes(f.severity)) return undefined;
  const { path, line } = f;
  if (path !== undefined && (typeof path !== "string" || path.length > PATH_MAX)) return undefined;
  if (line !== undefined && !(Number.isSafeInteger(line) && (line as number) > 0)) return undefined;
  return {
    severity: f.severity as FindingMeta["severity"],
    ...(path !== undefined && { path: path as string }),
    ...(line !== undefined && { line: line as number }),
  };
}

/** parseFindings reads a status's findings counts, or undefined when any part is invalid, so the verdict survives. */
export function parseFindings(value: unknown): FindingsReport | undefined {
  const f = (value ?? {}) as Record<string, unknown>;
  if (!isCount(f.blocking) || !isCount(f.minor) || !isCount(f.nit)) return undefined;
  if (!Array.isArray(f.items) || f.items.length > MAX_FINDINGS) return undefined;
  const items = f.items.map(item);
  if (items.some((entry) => entry === undefined)) return undefined;
  return { blocking: f.blocking, minor: f.minor, nit: f.nit, items: items as FindingMeta[] };
}

/** parseOutputHash reads a 64-digit lower-case hex hash, or undefined. */
export const parseOutputHash = (value: unknown): string | undefined =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? value : undefined;
