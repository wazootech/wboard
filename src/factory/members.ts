import { bindingKey, providerProblem, storableBindingProblem } from "@/core/scm/check.ts";
import { GITHUB } from "@/core/scm/github.ts";
import type { BindingRef } from "@/core/scm/types.ts";
import { classifyKeys, type Classified, isRecord, MEMBER_TABLE, MIRROR_TABLE } from "@/factory/classify.ts";
import { safeName } from "@/factory/limits.ts";

/** Entry is one `repositories` entry that names its repository by the provider's own ID. */
interface Entry {
  /** governing is the copy whose definition counts; the mirrors never govern. */
  governing: BindingRef;
  mirrors: BindingRef[];
  /** label is the `owner/name` the file gives it, for a refusal only. It proves nothing. */
  label: string;
}

const text = (value: unknown): value is string => typeof value === "string" && /\S/.test(value);
const refuse = (found: Classified, section: string, reason: string) =>
  void found.refusals.push({ section: `repositories${section}`, reason });

/** copyOf reads the provider and ID of one copy. Without a `codeForge` it is GitHub, whose host need not be given. */
function copyOf(value: Record<string, unknown>, found: Classified): BindingRef | undefined {
  const kind = value.codeForge ?? GITHUB.kind;
  const instance = value.instance ?? (kind === GITHUB.kind ? GITHUB.instance : undefined);
  const copy = { provider: { kind, instance }, id: value.id };
  const problem = instance === undefined ? undefined : providerProblem(copy.provider);
  if (instance === undefined) refuse(found, ".instance", "required for this codeForge");
  else if (problem) refuse(found, ".codeForge", problem);
  else if (typeof value.id !== "string") refuse(found, ".id", "required: the provider's own ID, as quoted text");
  else if (storableBindingProblem(copy, "repository"))
    refuse(found, ".id", "is not this provider's ID of a repository");
  else return copy as BindingRef;
  return undefined;
}

function mirrorsOf(value: unknown, found: Classified): BindingRef[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(isRecord)) {
    refuse(found, ".mirrors", "must be a list of mappings");
    return [];
  }
  return value.flatMap((mirror) => {
    const inner = classifyKeys(mirror, MIRROR_TABLE, "repositories.mirrors.");
    found.refusals.push(...inner.refusals);
    found.ignored.push(...inner.ignored);
    return copyOf(mirror, found) ?? [];
  });
}

function entryOf(value: unknown, found: Classified): Entry | undefined {
  if (!isRecord(value) || !text(value.owner) || !text(value.name)) {
    refuse(found, "", "entry needs an owner and a name");
    return undefined;
  }
  const inner = classifyKeys(value, MEMBER_TABLE, "repositories.");
  found.refusals.push(...inner.refusals);
  found.ignored.push(...inner.ignored);
  if (value.deferred !== undefined && typeof value.deferred !== "boolean")
    refuse(found, ".deferred", "must be true or false");
  const mirrors = mirrorsOf(value.mirrors, found);
  const governing = copyOf(value, found);
  return governing && { governing, mirrors, label: `${value.owner}/${value.name}` };
}

/** notListed says why the repository read as `repo` is no member: only its ID makes it one, never a name. */
function notListed(entries: Entry[], repo: string, at: BindingRef | undefined): string {
  if (!at) return "could not be checked: the provider gave no ID of this repository; try again";
  const key = bindingKey(at);
  const over = entries.find((e) => e.mirrors.some((mirror) => bindingKey(mirror) === key));
  if (over) {
    const named = over.label.split("/").map(safeName).join("/");
    const { provider } = over.governing;
    return `list this copy as a mirror: ${named} on ${provider.instance} governs it`;
  }
  if (entries.some((e) => e.label.toLowerCase() === repo.toLowerCase()))
    return "name this repository under another ID: the name now leads to a repository the file does not list";
  return "does not list this repository's ID";
}

/**
 * membersOf reads `repositories` where each entry names its repository by provider, instance and ID. `at` is the
 * provider's own answer for the repository read as `repo`, and nothing else makes it a member. A copy listed twice is
 * refused, so no more than one binding ever governs it. The answer is for the definition hash: IDs, never names.
 */
export function membersOf(value: unknown, repo: string, at: BindingRef | undefined, found: Classified): string[] {
  if (!Array.isArray(value)) {
    refuse(found, "", "must be a list");
    return [];
  }
  const entries = value.flatMap((entry) => entryOf(entry, found) ?? []);
  const keys = entries.flatMap((e) => [e.governing, ...e.mirrors].map(bindingKey));
  if (new Set(keys).size !== keys.length)
    refuse(found, "", "list one repository twice, so no one binding is stated to govern it");
  if (!at || !entries.some((e) => bindingKey(e.governing) === bindingKey(at)))
    refuse(found, "", notListed(entries, repo, at));
  return entries
    .map((e) => [bindingKey(e.governing), ...e.mirrors.map(bindingKey).sort()].join(" mirrored by "))
    .sort();
}
