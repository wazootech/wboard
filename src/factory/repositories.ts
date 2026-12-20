import { classifyKeys, type Classified, isRecord, REPOSITORY_TABLE } from "@/factory/classify.ts";

const TEXT = /\S/;

function isText(value: unknown): value is string {
  return typeof value === "string" && TEXT.test(value);
}

/** Repositories is the declared repositories and whether `repo` is one of them on GitHub. */
export interface Repositories {
  /** listed: sorted, `owner/name` on GitHub and `forge:owner/name` elsewhere. */
  listed: string[];
  scoped: boolean;
}

/**
 * repositoriesOf checks each `repositories` entry against the schema (known keys, non-empty strings, a boolean
 * `deferred`, no duplicates) and says whether `repo` (`owner/name`) is one governed on GitHub.
 */
export function repositoriesOf(value: unknown, repo: string, found: Classified): Repositories {
  const listed: string[] = [];
  const seen = new Set<string>();
  let scoped = false;
  if (!Array.isArray(value)) {
    found.refusals.push({ section: "repositories", reason: "must be a list" });
    return { listed, scoped };
  }
  for (const entry of value) {
    if (!isRecord(entry) || !isText(entry.owner) || !isText(entry.name)) {
      found.refusals.push({ section: "repositories", reason: "entry needs an owner and a name" });
      continue;
    }
    const inner = classifyKeys(entry, REPOSITORY_TABLE, "repositories.");
    found.refusals.push(...inner.refusals);
    found.ignored.push(...inner.ignored);
    const { codeForge, deferred } = entry;
    if (codeForge !== undefined && !isText(codeForge))
      found.refusals.push({ section: "repositories.codeForge", reason: "must be a non-empty string" });
    if (deferred !== undefined && typeof deferred !== "boolean")
      found.refusals.push({ section: "repositories.deferred", reason: "must be true or false" });
    const key = JSON.stringify([entry.owner, entry.name, codeForge, deferred]);
    if (seen.has(key)) found.refusals.push({ section: "repositories", reason: "duplicate entry" });
    seen.add(key);
    const forge = typeof codeForge === "string" ? codeForge : "github";
    const path = `${entry.owner}/${entry.name}`;
    listed.push(forge === "github" ? path : `${forge}:${path}`);
    if (forge === "github" && path.toLowerCase() === repo.toLowerCase()) scoped = true;
  }
  return { listed: listed.sort(), scoped };
}
