/** Said is a failure whose message wboard wrote for the person, so a page may show it as it is. */
export class Said extends Error {}

/** TransientError is a provider failure worth retrying later: a rate limit, a 5xx, a timeout or a network error. */
export class TransientError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "TransientError";
  }
}

/** AllowlistUnavailable is a read of the model allowlist that failed for a reason that may pass: a retry may succeed. */
export class AllowlistUnavailable extends Error {}

/**
 * ProviderAnswerError is a provider answering with a failure. The adapter's subclass says whether it is worth retrying,
 * since only it knows what its statuses mean, so the answer is never judged by its message. A scope source
 * (core/seal/source.ts) is the exception: for a temporary failure it must throw TransientError, the only kind the
 * capture reads as temporary.
 */
export class ProviderAnswerError extends Error {
  constructor(
    message: string,
    readonly transient: boolean,
  ) {
    super(message);
  }
}

/**
 * isTransient is true for a failure worth retrying: a TransientError, an answer its provider marks so, a timeout or a
 * network error. Anything else is an answer, and retrying would only repeat it. Retry logic asks this, so it need not
 * import a provider's error classes.
 */
export function isTransient(error: unknown): boolean {
  if (error instanceof TransientError) return true;
  if (error instanceof ProviderAnswerError) return error.transient;
  const name = typeof error === "object" && error !== null ? (error as { name?: unknown }).name : undefined;
  const timedOut = error instanceof Error && /timed out|timeout/i.test(error.message);
  return error instanceof TypeError || name === "TimeoutError" || name === "AbortError" || timedOut;
}
