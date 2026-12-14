import { ConfigError } from "@/config/parse.ts";
import type { CloudConfig } from "@/config/types.ts";

/** DEFAULT_CAPS are the caps on the org's key when `wboard.yml` sets none: $5 per session, $20 per person a month. */
export const DEFAULT_CAPS: CloudConfig["caps"] = { session: 5, person: 20 };

function dollars(value: unknown, where: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 10_000) {
    throw new ConfigError(`${where}: must be a number of dollars above 0`);
  }
  return value;
}

/** parseCloud checks the `cloud:` section of `wboard.yml`, filling in the default caps. */
export function parseCloud(value: unknown): CloudConfig {
  if (value === undefined || value === null) return { caps: { ...DEFAULT_CAPS } };
  if (typeof value !== "object" || Array.isArray(value)) throw new ConfigError("cloud: must be a map with caps");
  const caps = (value as Record<string, unknown>).caps ?? {};
  if (typeof caps !== "object" || caps === null || Array.isArray(caps)) {
    throw new ConfigError("cloud.caps: must be a map with session, person, and org");
  }
  const { session, person, org } = caps as Record<string, unknown>;
  return {
    caps: {
      session: dollars(session, "cloud.caps.session") ?? DEFAULT_CAPS.session,
      person: dollars(person, "cloud.caps.person") ?? DEFAULT_CAPS.person,
      org: dollars(org, "cloud.caps.org"),
    },
  };
}
