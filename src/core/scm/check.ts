import { MAX_TEXT, PROFILE } from "@/core/log/values.ts";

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

/** providerProblem refuses a provider reference that is missing, malformed, or holds an extra key. */
export function providerProblem(v: unknown): string | undefined {
  if (!plain(v)) return "provider is missing";
  const extra = extraKey(v, ["kind", "instance"]);
  if (extra !== undefined) return `provider has an extra key ${extra}`;
  if (typeof v.kind !== "string" || !KIND.test(v.kind)) return "provider kind is not a lower-case slug";
  if (typeof v.instance !== "string" || !INSTANCE.test(v.instance)) return "provider instance is not a lower-case host";
  return undefined;
}

function bindingProblem(v: unknown, subject: string): string | undefined {
  if (!plain(v)) return `${subject} has no binding`;
  if (providerProblem(v.provider)) return `${subject} has no provider`;
  const id = idProblem(v.id);
  if (id) return `${subject} has no binding ${id}`;
  return extraKey(v, ["provider", "id"]) === undefined ? undefined : `${subject} holds a locator`;
}

/** repoRefProblem refuses a repository reference without a canonical ID, provider, or binding ID. */
export function repoRefProblem(v: unknown): string | undefined {
  const subject = "repository reference";
  if (!plain(v)) return `${subject} is not an object`;
  if (typeof v.repo !== "string" || v.repo === "") return `${subject} has no repository ID`;
  if (!REPO.test(v.repo)) return `${subject} ID is not repo_<uuid>`;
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
  if (id) return `${subject} has no ${id}`;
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
  if (providerProblem(v.provider)) return `${subject} has no provider`;
  const account = idProblem(v.account);
  if (account) return `${subject} has no account ${account}`;
  const extra = extraKey(v, ["profile", "provider", "account"]);
  if (extra === undefined) return undefined;
  return extra === "login" ? `${subject} holds a login` : `${subject} holds a locator`;
}
