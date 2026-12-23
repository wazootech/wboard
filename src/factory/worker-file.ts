import { sha256Hex } from "@/core/log/hash.ts";
import { classifyKeys, HARNESS_TABLE, isRecord, WORKER_TABLE } from "@/factory/classify.ts";
import { lf } from "@/factory/limits.ts";
import type { Refusal } from "@/factory/types.ts";
import { parseYaml } from "@/factory/yaml.ts";

const ROLES = ["foreman", "triage", "spec", "implement", "review", "verify", "custom"];

/** WorkerRead is one worker file read on its own, before it is resolved against the factory defaults. */
export interface WorkerRead {
  refusals: Refusal[];
  ignored: string[];
  kind: string;
  /** model: the worker's own model, or null when it inherits. */
  model: string | null;
  promptHash: string;
  spawnableBy: string[] | null;
}

/** splitWorker separates the frontmatter from the body of an LF-normalised `worker.md`. Null means a missing or unclosed fence. */
export function splitWorker(text: string): { front: string; body: string } | null {
  if (!text.startsWith("---\n")) return null;
  const close = text.indexOf("\n---\n", 3);
  if (close >= 0) return { front: text.slice(4, close), body: text.slice(close + 5) };
  return text.endsWith("\n---") ? { front: text.slice(4, -4), body: "" } : null;
}

/** modelOf reads a model from a worker's `model` or `harness`; a string is the model, null or absent inherits. */
export function modelOf(scope: string, value: unknown, refusals: Refusal[]): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && value.trim() !== "") return value;
  refusals.push({ section: `${scope}model`, reason: "model must be a non-empty string" });
  return null;
}

/**
 * harnessModel reads `harness`: the type must be claude-code, and the other keys follow HARNESS_TABLE. A default
 * harness (`isDefault`) needs a type; a worker's harness needs a type, a model, a reasoningLevel or an auth.
 */
export function harnessModel(
  scope: string,
  harness: unknown,
  refusals: Refusal[],
  ignored: string[],
  isDefault = false,
): string | null {
  if (!isRecord(harness)) {
    refusals.push({ section: `${scope}harness`, reason: "harness must be an object" });
    return null;
  }
  const found = classifyKeys(harness, HARNESS_TABLE, `${scope}harness.`);
  refusals.push(...found.refusals);
  ignored.push(...found.ignored);
  const type = harness.type;
  const hasType = typeof type === "string";
  const hasAny = hasType || typeof harness.model === "string" || "reasoningLevel" in harness || "auth" in harness;
  if (isDefault ? !hasType : !hasAny)
    refusals.push({ section: `${scope}harness`, reason: "harness is missing what the schema requires" });
  if (type !== undefined && type !== null && type !== "claude-code")
    refusals.push({ section: `${scope}harness.type`, reason: "only claude-code is supported" });
  return modelOf(`${scope}harness.`, harness.model, refusals);
}

function spawnable(value: unknown, refusals: Refusal[], scope: string): string[] | null {
  if (value === undefined) return null;
  if (
    Array.isArray(value) &&
    value.every((item) => typeof item === "string" && item.trim() !== "") &&
    new Set(value).size === value.length
  )
    return [...value] as string[];
  refusals.push({ section: `${scope}spawnableBy`, reason: "must be a list of worker names" });
  return null;
}

/** readWorker reads one `worker.md`. Every problem is a refusal; nothing is dropped. */
export function readWorker(name: string, raw: string): WorkerRead {
  const scope = `workers/${name}:`;
  const read: WorkerRead = {
    refusals: [],
    ignored: [],
    kind: "custom",
    model: null,
    promptHash: "",
    spawnableBy: null,
  };
  const parts = splitWorker(lf(raw));
  const yaml = parts ? parseYaml(parts.front) : null;
  if (!parts || !yaml || !yaml.ok) {
    read.refusals.push({
      section: `workers/${name}/worker.md`,
      reason: yaml && !yaml.ok ? yaml.reason : "frontmatter is missing or not closed",
    });
    return read;
  }
  const front = yaml.value ?? {};
  if (!isRecord(front)) {
    read.refusals.push({ section: `workers/${name}/worker.md`, reason: "frontmatter must be a mapping" });
    return read;
  }
  const found = classifyKeys(front, WORKER_TABLE, scope);
  read.refusals.push(...found.refusals);
  read.ignored.push(...found.ignored);
  if ("model" in front && "harness" in front)
    read.refusals.push({ section: `${scope}model`, reason: "model and harness together" });
  read.model =
    "harness" in front
      ? harnessModel(scope, front.harness, read.refusals, read.ignored)
      : modelOf(scope, front.model, read.refusals);
  if (typeof front.workerRole === "string" && ROLES.includes(front.workerRole)) read.kind = front.workerRole;
  else if (front.workerRole !== undefined && front.workerRole !== null)
    read.refusals.push({ section: `${scope}workerRole`, reason: "not a role" });
  read.spawnableBy = spawnable(front.spawnableBy, read.refusals, scope);
  read.ignored = read.ignored.map((item) => item.replace(":", "/"));
  read.promptHash = sha256Hex(parts.body);
  return read;
}
