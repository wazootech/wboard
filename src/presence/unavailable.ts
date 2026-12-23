/** TRY_AGAIN is what a person or a client is told when GitHub did not say whether they are a member. */
export const TRY_AGAIN = "GitHub did not answer the membership check. Try again in a minute.";

/**
 * GitHubUnavailable is a membership check GitHub did not answer: a limit, a server error or a timeout. Nobody is let
 * in on it, and nobody is taken for a non-member or signed out.
 */
export class GitHubUnavailable extends Error {
  constructor() {
    super(TRY_AGAIN);
  }
}

/** unavailable is the 503 a failed check is answered with. */
export const unavailable = (): Response =>
  Response.json({ error: TRY_AGAIN }, { status: 503, headers: { "retry-after": "60" } });

/** orUnavailable answers a GitHubUnavailable as unavailable does, and throws anything else on. */
export function orUnavailable(error: unknown): Response {
  if (error instanceof GitHubUnavailable) return unavailable();
  throw error;
}
