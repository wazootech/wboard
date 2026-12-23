import type { TaskRef } from "@/backend/managed-agents-map.ts";
import { GitHubStatusError, type GitHubRead, githubGet } from "@/github/rest.ts";
import { Said } from "@/core/scm/transient.ts";

/**
 * The checks a branch requires (#170): read from the rules that apply to it, and from its legacy branch protection, so
 * a required check that has not been created yet keeps the pull request from reading green. Both need only Metadata or
 * Contents read, which every read token wboard uses has. A refused or malformed answer throws: unknown rules are never
 * read as "none".
 */

/** RequiredCheck is one check a branch requires: its context name, and the App that must make it, when one is named. */
export interface RequiredCheck {
  context: string;
  /** integrationId is the GitHub App ID that must supply the check; undefined accepts any source. */
  integrationId?: number;
}

/** RULES_PAGES caps how many pages of rules wboard reads for one branch; a branch with more is unknown. */
export const RULES_PAGES = 5;

interface RuleJson {
  type?: unknown;
  parameters?: { required_status_checks?: unknown } | null;
}

interface BranchJson {
  protected?: unknown;
  protection?: {
    enabled?: unknown;
    required_status_checks?: { enforcement_level?: unknown; contexts?: unknown; checks?: unknown } | null;
  } | null;
}

const JSON_TYPE = "application/vnd.github+json";
const PAGE = 100;

/** toCheck reads one required check, or throws when it is not one, so a malformed rule is unknown, not empty. */
function toCheck(json: unknown, appKey: "integration_id" | "app_id"): RequiredCheck {
  const item = (json ?? {}) as Record<string, unknown>;
  if (typeof item.context !== "string" || item.context === "") throw new Said("GitHub listed a malformed check rule");
  const app = item[appKey];
  return typeof app === "number" && app > 0 ? { context: item.context, integrationId: app } : { context: item.context };
}

/**
 * planLimit is true for GitHub's 403 on rulesets for a private repository on a plan without them: no ruleset can apply,
 * so there are none. Any other 403 is a refusal or a rate limit, never "none".
 */
const planLimit = (error: unknown) =>
  error instanceof GitHubStatusError && error.status === 403 && /upgrade to github pro/i.test(error.detail);

/** rulesChecks reads the required checks every active ruleset puts on a branch. */
async function rulesChecks(read: GitHubRead, ref: TaskRef, branch: string): Promise<RequiredCheck[]> {
  const checks: RequiredCheck[] = [];
  for (let page = 1; page <= RULES_PAGES; page++) {
    const path = `/rules/branches/${encodeURIComponent(branch)}?per_page=${PAGE}&page=${page}`;
    const rules: unknown = await githubGet(read, ref, path, JSON_TYPE).then(
      (r) => r.json(),
      (error: unknown) => (planLimit(error) ? [] : Promise.reject(error)),
    );
    if (!Array.isArray(rules)) throw new Said("GitHub gave the branch rules in an unknown shape");
    for (const rule of rules as RuleJson[]) {
      if (rule?.type !== "required_status_checks") continue;
      const list = rule.parameters?.required_status_checks;
      if (!Array.isArray(list)) throw new Said("GitHub listed a malformed check rule");
      checks.push(...list.map((item) => toCheck(item, "integration_id")));
    }
    if (rules.length < PAGE) return checks;
  }
  throw new Said(`the branch has more than ${RULES_PAGES * PAGE} rules`);
}

/** protectionChecks reads the required checks of a branch's legacy protection, from its branch answer. */
async function protectionChecks(read: GitHubRead, ref: TaskRef, branch: string): Promise<RequiredCheck[]> {
  const path = `/branches/${encodeURIComponent(branch)}`;
  const json = (await (await githubGet(read, ref, path, JSON_TYPE)).json()) as BranchJson;
  if (json?.protected === false) return [];
  if (json?.protected !== true || !json.protection) throw new Said("GitHub did not say how the branch is protected");
  const required = json.protection.required_status_checks;
  if (json.protection.enabled === false || !required || required.enforcement_level === "off") return [];
  const { checks, contexts } = required;
  if (!Array.isArray(checks) || !Array.isArray(contexts)) throw new Said("GitHub listed malformed required checks");
  const fromChecks = checks.map((item) => toCheck(item, "app_id"));
  const named = new Set(fromChecks.map((check) => check.context));
  const bare = contexts
    .filter((context) => !named.has(context as string))
    .map((context) => toCheck({ context }, "app_id"));
  return [...fromChecks, ...bare];
}

/**
 * readRequired reads every check a branch requires, from its rulesets and its legacy protection, without duplicates.
 * Any failure throws, so the caller retries a transient one and sends anything else to a person.
 */
export async function readRequired(read: GitHubRead, ref: TaskRef, branch: string): Promise<RequiredCheck[]> {
  const [rules, legacy] = await Promise.all([rulesChecks(read, ref, branch), protectionChecks(read, ref, branch)]);
  const seen = new Map<string, RequiredCheck>();
  for (const check of [...rules, ...legacy]) seen.set(`${check.context}\n${check.integrationId ?? ""}`, check);
  return [...seen.values()];
}
