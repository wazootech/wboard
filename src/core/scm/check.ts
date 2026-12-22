import { MAX_TEXT, PROFILE } from "@/core/log/values.ts";
import type { BindingRef } from "@/core/scm/types.ts";

const KIND = /^[a-z][a-z0-9-]{0,31}$/;
const INSTANCE = /^[a-z0-9][a-z0-9.:-]{0,99}$/;
const REPO = /^repo_[0-9a-f-]{36}$/;
// oxlint-disable-next-line no-control-regex -- control characters are what this refuses
const BAD_ID = /[\s\u0000-\u001f\u007f]/;

function plain(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function extraKey(v: Record<string, unknown>, keys: string[]): string | undefined {
  return Object.keys(v).find((k) => !keys.includes(k));
}

/** idProblem refuses a provider-scoped ID that is not a string, is empty, too long, ill-formed, or has whitespace. */
export function idProblem(v: unknown): string | undefined {
  if (typeof v !== "string") return "ID is not a string";
  if (v === "") return "ID is empty";
  if (v.length > MAX_TEXT) return `ID is over ${MAX_TEXT} characters`;
  if (!v.isWellFormed()) return "ID is ill-formed";
  if (BAD_ID.test(v)) return "ID has whitespace or a control character";
  return undefined;
}

/** bindingKey is one text for a binding, so that a map can be keyed by it. */
export function bindingKey(b: BindingRef): string {
  return JSON.stringify([b.provider.kind, b.provider.instance, b.id]);
}

/** providerProblem refuses a provider reference that is missing, malformed, or holds an extra key. */
export function providerProblem(v: unknown): string | undefined {
  if (!plain(v)) return "provider is missing";
  const extra = extraKey(v, ["kind", "instance"]);
  if (extra !== undefined) return `provider has an extra key ${extra}`;
  if (typeof v.kind !== "string" || !KIND.test(v.kind)) return "provider kind is not a lower-case slug";
  if (typeof v.instance !== "string" || !INSTANCE.test(v.instance)) return "provider instance is not a lower-case host";
  return undefined;
}

function providerRefProblem(v: unknown, subject: string): string | undefined {
  if (v === undefined) return `${subject} has no provider`;
  const problem = providerProblem(v);
  return problem ? `${subject} has a bad provider: ${problem}` : undefined;
}

/** bindingProblem refuses a binding reference that is not an object, lacks a provider or ID, or holds an extra key. */
export function bindingProblem(v: unknown, subject: string): string | undefined {
  if (!plain(v)) return `${subject} has no binding`;
  const provider = providerRefProblem(v.provider, subject);
  if (provider) return provider;
  const id = idProblem(v.id);
  if (id) return `${subject} has a bad binding ID: ${id}`;
  return extraKey(v, ["provider", "id"]) === undefined ? undefined : `${subject} holds a locator`;
}

/**
 * storableBindingProblem is bindingProblem for a binding that will be written down: its ID must be the provider's own,
 * never a name, such as the process-local refs of `knownDirectory`. Only GitHub is checked strictly: its ID is a number.
 * Another provider's ID only may not hold a "/", plain or percent-encoded, so a bare name such as `app` still passes.
 */
export function storableBindingProblem(v: unknown, subject: string): string | undefined {
  const problem = bindingProblem(v, subject);
  if (problem) return problem;
  const { provider, id } = v as BindingRef;
  const named = provider.kind === "github" ? !/^[1-9][0-9]{0,19}$/.test(id) : /\/|%2f/i.test(id);
  if (named) return `${subject} has a name as its binding ID`;
  // Refused here, at first registration, rather than when an event that holds the key cannot be appended.
  const long = bindingKey(v as BindingRef).length > MAX_TEXT;
  return long ? `${subject} has a binding over ${MAX_TEXT} characters as a key` : undefined;
}

/** storableRepoRefProblem is repoRefProblem for a reference that will be written down on a record. */
export function storableRepoRefProblem(v: unknown): string | undefined {
  return repoRefProblem(v) ?? storableBindingProblem((v as { binding: unknown }).binding, "repository reference");
}

/** repoIdProblem refuses a canonical repository ID that is missing or not repo_<uuid>. */
export function repoIdProblem(v: unknown, subject: string): string | undefined {
  if (typeof v !== "string" || v === "") return `${subject} has no repository ID`;
  return REPO.test(v) ? undefined : `${subject} ID is not repo_<uuid>`;
}

/** repoRefProblem refuses a repository reference without a canonical ID, provider, or binding ID. */
export function repoRefProblem(v: unknown): string | undefined {
  const subject = "repository reference";
  if (!plain(v)) return `${subject} is not an object`;
  const repo = repoIdProblem(v.repo, subject);
  if (repo) return repo;
  const binding = bindingProblem(v.binding, subject);
  if (binding) return binding;
  return extraKey(v, ["repo", "binding"]) === undefined ? undefined : `${subject} holds a locator`;
}

/** scoped checks a reference that holds a repository, an ID, and `own` further keys. */
function scoped(v: unknown, subject: string, own: string[], prefix: string): string | undefined {
  if (!plain(v)) return `${subject} is not an object`;
  if (v.repo === undefined) return `${subject} has no repository`;
  const repo = repoRefProblem(v.repo);
  if (repo) return `${prefix}${repo}`;
  const id = idProblem(v.id);
  if (id) return `${subject} has an invalid ID: ${id}`;
  return extraKey(v, ["repo", "id", ...own]) === undefined ? undefined : `${subject} holds a locator`;
}

/** workItemRefProblem refuses a work item reference with no repository, unknown kind, no ID, or an extra key. */
export function workItemRefProblem(v: unknown): string | undefined {
  const subject = "work item reference";
  if (plain(v) && v.repo !== undefined && v.kind !== "issue" && v.kind !== "change") {
    return `${subject} has an unknown kind`;
  }
  return scoped(v, subject, ["kind"], "work item: ");
}

/** changeRefProblem refuses a change reference with no repository, no ID, or an extra key. */
export function changeRefProblem(v: unknown): string | undefined {
  return scoped(v, "change reference", [], "change: ");
}

/** revisionRefProblem refuses a revision reference with no repository, no ID, or an extra key. */
export function revisionRefProblem(v: unknown): string | undefined {
  return scoped(v, "revision reference", [], "revision: ");
}

/** linkedIdentityRefProblem refuses a linked identity with no profile, provider, or account ID, or a login. */
export function linkedIdentityRefProblem(v: unknown): string | undefined {
  const subject = "linked identity";
  if (!plain(v)) return `${subject} is not an object`;
  if (typeof v.profile !== "string" || !PROFILE.test(v.profile)) return `${subject} has no profile`;
  const provider = providerRefProblem(v.provider, subject);
  if (provider) return provider;
  const account = idProblem(v.account);
  if (account) return `${subject} has a bad account: ${account}`;
  const extra = extraKey(v, ["profile", "provider", "account"]);
  if (extra === undefined) return undefined;
  return extra === "login" ? `${subject} holds a login` : `${subject} holds a locator`;
}
