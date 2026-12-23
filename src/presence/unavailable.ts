import { Said } from "@/core/scm/transient.ts";

/** TRY_AGAIN is what a person or a client is told when GitHub did not say whether they are a member. */
export const TRY_AGAIN = "GitHub did not answer the membership check. Try again in a minute.";

/** sso is what to do when GitHub asks for SAML single sign-on first. */
const sso = (org: string) =>
  `GitHub requires SAML single sign-on for ${org}. Authorize wboard with it on GitHub, then sign in again.`;

/** forbidden is what to do when GitHub refuses the check itself, for a reason that waiting does not change. */
const forbidden = (org: string) =>
  `GitHub refused to check your membership of ${org}. Sign out and in again; if that fails, ask an org owner to ` +
  "check your access and the wboard GitHub App's Members permission.";

/**
 * GitHubUnavailable is a membership check with no answer: a limit, a server error, a timeout (503), or a refusal of
 * the check itself (403). Nobody is let in on it, and nobody is taken for a non-member or signed out.
 */
export class GitHubUnavailable extends Said {
  constructor(
    message = TRY_AGAIN,
    readonly status: 403 | 503 = 503,
    /** retryAfter is how many seconds GitHub is left alone after this, from 15 to 60. */
    readonly retryAfter = 15,
  ) {
    super(message);
  }
}

/** pauseAfter is the pause GitHub's `retry-after` asks for, held between 15 and 60 seconds. */
export const pauseAfter = (response?: Response) =>
  Math.min(60, Math.max(15, Number(response?.headers.get("retry-after")) || 0));

/** failedCheck is why GitHub's answer says nothing about membership. A 403 for a rate limit passes; others stay. */
export async function failedCheck(org: string, response: Response): Promise<GitHubUnavailable> {
  const limit = new GitHubUnavailable(TRY_AGAIN, 503, pauseAfter(response));
  if (response.status !== 403) return limit;
  const limited =
    response.headers.get("x-ratelimit-remaining") === "0" ||
    response.headers.has("retry-after") ||
    /rate limit|abuse/i.test(await response.text().catch(() => ""));
  if (limited) return limit;
  return new GitHubUnavailable(response.headers.has("x-github-sso") ? sso(org) : forbidden(org), 403);
}

/** unavailable is the answer to a failed check: 503 with when to try again, or 403 with what to do. */
export function unavailable(error: GitHubUnavailable = new GitHubUnavailable()): Response {
  const headers: Record<string, string> = error.status === 503 ? { "retry-after": String(error.retryAfter) } : {};
  return Response.json({ error: error.message }, { status: error.status, headers });
}

/** orUnavailable answers a GitHubUnavailable as unavailable does, and throws anything else on. */
export function orUnavailable(error: unknown): Response {
  if (error instanceof GitHubUnavailable) return unavailable(error);
  throw error;
}
