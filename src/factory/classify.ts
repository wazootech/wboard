import { safeName } from "@/factory/limits.ts";
import type { Refusal } from "@/factory/types.ts";

/**
 * Rule is what wboard does with a key: `accept` reads it, `warn` records and ignores it, `refuse` refuses it unless it
 * is null, and `nonempty` refuses it unless it is empty.
 */
export type Rule = "accept" | "warn" | "refuse" | "nonempty";

/** Table maps every key the Open Factory Spec 0.2.0 schema defines for one object to its rule. */
export type Table = Readonly<Record<string, Rule>>;

/** FACTORY_TABLE classifies the keys of `factory.yaml`. */
export const FACTORY_TABLE: Table = {
  schemaVersion: "accept",
  name: "accept",
  repositories: "accept",
  workerDefaults: "accept",
  codeForges: "accept",
  description: "warn",
  secrets: "nonempty",
  mcpServers: "nonempty",
  integrations: "nonempty",
  hooks: "refuse",
  networkPolicy: "refuse",
  cloudProviders: "refuse",
  scorerDefaults: "refuse",
  blueprint: "refuse",
};

/** DEFAULTS_TABLE classifies the keys of `workerDefaults`. */
export const DEFAULTS_TABLE: Table = {
  model: "accept",
  harness: "accept",
  runner: "refuse",
  secrets: "nonempty",
  mcpServers: "nonempty",
  hooks: "refuse",
};

/** WORKER_TABLE classifies the frontmatter keys of `worker.md`. */
export const WORKER_TABLE: Table = {
  workerRole: "accept",
  spawnableBy: "accept",
  model: "accept",
  harness: "accept",
  description: "warn",
  extends: "refuse",
  params: "refuse",
  runner: "refuse",
  hooks: "refuse",
  networkPolicy: "refuse",
  secrets: "nonempty",
  mcpServers: "nonempty",
  requiredRepos: "nonempty",
};

/** HARNESS_TABLE classifies the keys of a `harness` object. */
export const HARNESS_TABLE: Table = {
  type: "accept",
  model: "accept",
  reasoningLevel: "refuse",
  auth: "refuse",
};

/** DIRECTORY_RULES classifies the root directories the spec defines; `workers` is read, not classified. */
export const DIRECTORY_RULES: Table = {
  automations: "refuse",
  skills: "refuse",
  scorers: "refuse",
  benchmarks: "refuse",
  webhooks: "refuse",
  runners: "warn",
};

/** isRecord is true for a plain object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  return isRecord(value) && Object.keys(value).length === 0;
}

/** Classified is the outcome of checking one object's keys against a table. */
export interface Classified {
  refusals: Refusal[];
  ignored: string[];
}

/** classifyKeys applies a table to an object. An unknown key without the `x-` prefix refuses; an `x-` key is ignored. */
export function classifyKeys(value: Record<string, unknown>, table: Table, scope: string): Classified {
  const out: Classified = { refusals: [], ignored: [] };
  for (const [key, item] of Object.entries(value)) {
    const where = `${scope}${safeName(key)}`;
    const rule = Object.hasOwn(table, key) ? table[key] : undefined;
    if (rule === undefined) {
      if (key.startsWith("x-")) out.ignored.push(where);
      else out.refusals.push({ section: where, reason: "unknown key" });
    } else if (rule === "warn") out.ignored.push(where);
    else if (rule === "refuse" && item !== null) out.refusals.push({ section: where, reason: "not supported" });
    else if (rule === "nonempty" && !isEmpty(item)) out.refusals.push({ section: where, reason: "not supported" });
  }
  return out;
}
