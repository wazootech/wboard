/** TransientError is a provider failure worth retrying later: a rate limit, a 5xx, a timeout or a network error. */
export class TransientError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "TransientError";
  }
}

/** isTransient is true for a TransientError, so retry logic need not import a provider's error classes. */
export function isTransient(e: unknown): e is TransientError {
  return e instanceof TransientError;
}
