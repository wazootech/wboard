import { safeName } from "@/factory/limits.ts";
import type { Refusal } from "@/factory/types.ts";

/**
 * Rule is what wboard does with a key: `accept` reads it, `warn` records and ignores a text value (string or null) and
 * refuses any other, `refuse` refuses it, `nullable` refuses it unless it is null, `emptyList` refuses it unless it is
 * `[]`, and `emptyMap` refuses it unless it is `{}`. Each rule matches the type the schema gives the key.
 */
export type Rule = "accept" | "warn" | "refuse" | "nullable" | "emptyList" | "emptyMap";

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
  secrets: "emptyList",
  mcpServers: "emptyMap",
  integrations: "emptyList",
  hooks: "refuse",
  networkPolicy: "nullable",
  cloudProviders: "refuse",
  scorerDefaults: "refuse",
  blueprint: "refuse",
};

/** DEFAULTS_TABLE classifies the keys of `workerDefaults`. */
export const DEFAULTS_TABLE: Table = {
  model: "accept",
  harness: "accept",
  runner: "nullable",
  secrets: "emptyList",
  mcpServers: "emptyMap",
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
  runner: "nullable",
  hooks: "refuse",
  networkPolicy: "nullable",
  secrets: "emptyList",
  mcpServers: "emptyMap",
  requiredRepos: "emptyList",
};

/** REPOSITORY_TABLE classifies the keys of a `repositories` entry; `repositories.ts` checks their values. */
export const REPOSITORY_TABLE: Table = {
  owner: "accept",
  name: "accept",
  codeForge: "accept",
  deferred: "accept",
};

/** MIRROR_TABLE classifies the keys of an entry's mirror, in a file of `REFS_VERSION`. */
export const MIRROR_TABLE: Table = { codeForge: "accept", instance: "accept", id: "accept" };

/** MEMBER_TABLE classifies the keys of a `repositories` entry in a file of `REFS_VERSION`. */
export const MEMBER_TABLE: Table = { ...REPOSITORY_TABLE, ...MIRROR_TABLE, mirrors: "accept" };

/** HARNESS_TABLE classifies the keys of a `harness` object. */
export const HARNESS_TABLE: Table = {
  type: "accept",
  model: "accept",
  reasoningLevel: "nullable",
  auth: "nullable",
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
  if (value === null || typeof value !== "object") return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function violates(rule: Rule, item: unknown): boolean {
  if (rule === "refuse") return true;
  if (rule === "nullable") return item !== null;
  if (rule === "emptyList") return !(Array.isArray(item) && item.length === 0);
  if (rule === "emptyMap") return !(isRecord(item) && Object.keys(item).length === 0);
  if (rule === "warn") return item !== null && typeof item !== "string";
  return false;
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
    } else if (violates(rule, item)) {
      out.refusals.push({ section: where, reason: rule === "warn" ? "must be text" : "not supported" });
    } else if (rule === "warn") out.ignored.push(where);
  }
  return out;
}
