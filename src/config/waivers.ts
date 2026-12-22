/** WAIVER_ROLES are the values `waivers.minimumRole` takes, lowest first; `owner` is an org owner. */
export const WAIVER_ROLES = ["write", "maintain", "admin", "owner"] as const;

/** WaiverRole is the least a person must be to waive a run's evidence. */
export type WaiverRole = (typeof WAIVER_ROLES)[number];

/**
 * WaiverSettings is the org's `waivers:` section of `wboard.yml`: who may waive unsettled evidence (#315). An invalid
 * value is kept as the key it is under, so every waiver is refused by name and the board still loads.
 */
export type WaiverSettings = { minimumRole: WaiverRole; ownRuns: boolean } | { invalid: string };

const KEYS = ["minimumRole", "ownRuns"];

/** parseWaivers reads `waivers:`. A missing section or key takes its default; an unknown key or value is invalid. */
export function parseWaivers(value: unknown): WaiverSettings {
  if (value !== undefined && value !== null && (typeof value !== "object" || Array.isArray(value)))
    return { invalid: "waivers" };
  const record = (value ?? {}) as Record<string, unknown>;
  // A misspelled key would silently fall back to the loosest default.
  const unknown = Object.keys(record).find((key) => !KEYS.includes(key));
  if (unknown !== undefined) return { invalid: `waivers.${unknown}` };
  const minimumRole = record.minimumRole === undefined ? "write" : record.minimumRole;
  if (!(WAIVER_ROLES as readonly unknown[]).includes(minimumRole)) return { invalid: "waivers.minimumRole" };
  const ownRuns = record.ownRuns === undefined ? true : record.ownRuns;
  if (typeof ownRuns !== "boolean") return { invalid: "waivers.ownRuns" };
  return { minimumRole: minimumRole as WaiverRole, ownRuns };
}
