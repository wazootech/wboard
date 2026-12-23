import {
  classifyKeys,
  DEFAULTS_TABLE,
  DIRECTORY_RULES,
  FACTORY_TABLE,
  isRecord,
  type Classified,
} from "@/factory/classify.ts";
import { checkLimits, LIMITS, safeName } from "@/factory/limits.ts";
import {
  type FactoryFiles,
  type FactoryParse,
  type FactoryRole,
  type Refusal,
  REFS_VERSION,
  SPEC_VERSION,
} from "@/factory/types.ts";
import { repositoriesOf } from "@/factory/repositories.ts";
import { membersOf } from "@/factory/members.ts";
import type { BindingRef } from "@/core/scm/types.ts";
import { harnessModel, modelOf, readWorker } from "@/factory/worker-file.ts";
import { parseYaml } from "@/factory/yaml.ts";

const PRINTABLE = /^[^\p{C}]+$/u;

/** defaultModel reads `workerDefaults`: exactly one of `model` and a claude-code `harness`. */
function defaultModel(value: unknown, found: Classified): string | null {
  if (!isRecord(value)) {
    found.refusals.push({ section: "workerDefaults", reason: "must be a mapping" });
    return null;
  }
  const inner = classifyKeys(value, DEFAULTS_TABLE, "workerDefaults.");
  found.refusals.push(...inner.refusals);
  found.ignored.push(...inner.ignored);
  if ("model" in value === "harness" in value)
    found.refusals.push({ section: "workerDefaults.model", reason: "exactly one of model and harness" });
  const refusals: Refusal[] = [];
  const model =
    "harness" in value
      ? harnessModel("workerDefaults.", value.harness, refusals, found.ignored, true)
      : modelOf("workerDefaults.", value.model, refusals);
  found.refusals.push(...refusals);
  if (model === null && refusals.length === 0 && ("model" in value || "harness" in value))
    found.refusals.push({ section: "workerDefaults.model", reason: "a default model is required" });
  return model;
}

/**
 * parseFactory reads a repository's factory files. `repo` is `owner/name`, and `at` the provider's ID of it, which a
 * file of REFS_VERSION needs. Nothing partial comes back. A refusal lists at most LIMITS.refusals sections, with one
 * more saying how many were left out.
 */
export function parseFactory(files: FactoryFiles, repo: string, at?: BindingRef): FactoryParse {
  const parsed = parseAll(files, repo, at);
  if (parsed.ok || parsed.refusals.length <= LIMITS.refusals) return parsed;
  const left = parsed.refusals.length - LIMITS.refusals;
  const shown = parsed.refusals.slice(0, LIMITS.refusals);
  return { ...parsed, refusals: [...shown, { section: "refusals", reason: `${left} more not shown` }] };
}

/** fail builds a refused parse, counting every refusal and ignored name before any list is cut. */
function fail(refusals: Refusal[], ignored: string[], ignoredTotal = ignored.length): FactoryParse {
  return { ok: false, refusals, ignored, refusedTotal: refusals.length, ignoredTotal };
}

/** repositories reads the list the way the file's version writes it, and says if this repository is not in it. */
function repositories(version: unknown, value: unknown, repo: string, at: BindingRef | undefined, found: Classified) {
  if (version === REFS_VERSION) return membersOf(value, repo, at, found);
  const repos = repositoriesOf(value, repo, found);
  if (!repos.scoped)
    found.refusals.push({ section: "repositories", reason: "does not list this repository on github" });
  return repos.listed;
}

function parseAll(files: FactoryFiles, repo: string, at: BindingRef | undefined): FactoryParse {
  const refusals = checkLimits(files);
  if (refusals.length > 0) return fail(refusals, []);
  const yaml = parseYaml(files.factory);
  if (!yaml.ok) return fail([{ section: "factory.yaml", reason: yaml.reason }], []);
  if (!isRecord(yaml.value)) return fail([{ section: "factory.yaml", reason: "must be a mapping" }], []);
  const root = yaml.value;
  const found = classifyKeys(root, FACTORY_TABLE, "");
  const version = root.schemaVersion;
  if (version !== SPEC_VERSION && version !== REFS_VERSION) {
    const given = typeof version === "string" || typeof version === "number";
    const seen = given ? String(version).split("+").map(safeName).join("+") : "none";
    const reason = `found ${seen}, supported ${SPEC_VERSION} and ${REFS_VERSION}`;
    found.refusals.push({ section: "schemaVersion", reason });
  }
  const name = typeof root.name === "string" ? root.name.trim() : "";
  if (name === "" || name.length > LIMITS.nameChars || !PRINTABLE.test(name))
    found.refusals.push({ section: "name", reason: "must be 1 to 80 printable characters" });
  const forges = root.codeForges;
  if (forges !== undefined && !(Array.isArray(forges) && forges.length === 1 && forges[0] === "github"))
    found.refusals.push({ section: "codeForges", reason: "only github is supported" });
  const listed = repositories(version, root.repositories, repo, at, found);
  const model = defaultModel(root.workerDefaults, found);
  for (const dir of files.directories) {
    const rule = Object.hasOwn(DIRECTORY_RULES, dir) ? DIRECTORY_RULES[dir] : undefined;
    if (rule === "refuse") found.refusals.push({ section: `${safeName(dir)}/`, reason: "directory not supported" });
    if (rule === "warn") found.ignored.push(`${safeName(dir)}/`);
  }
  const roles: FactoryRole[] = [];
  const names = Object.keys(files.workers).sort();
  let foremen = 0;
  for (const worker of names) {
    const read = readWorker(worker, files.workers[worker] ?? "");
    found.refusals.push(...read.refusals);
    found.ignored.push(...read.ignored);
    if (read.kind === "foreman") foremen++;
    if (files.workerDirectories[worker]?.includes("skills"))
      found.refusals.push({ section: `workers/${worker}/skills/`, reason: "directory not supported" });
    for (const other of read.spawnableBy ?? [])
      if (!names.includes(other))
        found.refusals.push({ section: `workers/${worker}:spawnableBy`, reason: "names a worker not declared" });
    const own = read.model ?? model;
    if (own !== null)
      roles.push({
        name: worker,
        kind: read.kind,
        model: own,
        promptHash: read.promptHash,
        spawnableBy: read.spawnableBy,
      });
  }
  if (foremen !== 1) found.refusals.push({ section: "workers", reason: `exactly one foreman, found ${foremen}` });
  const every = [...new Set(found.ignored)].sort().map((item) => item.slice(0, LIMITS.nameChars));
  const ignored = every.slice(0, LIMITS.ignoredNames);
  if (found.refusals.length > 0) return fail(found.refusals, ignored, every.length);
  const coordinator = roles.find((role) => role.kind === "foreman")?.name ?? "";
  return {
    ok: true,
    ignoredTotal: every.length,
    factory: {
      specVersion: String(version),
      name,
      repositories: listed,
      roles,
      coordinator,
      ignored,
    },
  };
}
