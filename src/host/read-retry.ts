import { isTransient } from "@/backend/review-policy/pull.ts";

/** READ_RETRIES is how many more times a reviewer's material is read after a transient failure (#374). */
export const READ_RETRIES = 2;

/** READ_WAIT_MS is the short wait before each new try. */
export const READ_WAIT_MS = 2_000;

/** RetryDeps is what retrying a read touches, replaceable in tests. */
export interface RetryDeps {
  /** alive reports the run as running, so the server does not count the wait as a no-show. */
  alive?: () => void;
  sleep?: (ms: number) => Promise<void>;
  log: (line: string) => void;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * readWithRetry runs `read`, and runs it again up to READ_RETRIES more times when it fails with a transient error,
 * logging one line per retry. Any other error, and the last transient one, is thrown as it is.
 */
export async function readWithRetry<T>(read: () => Promise<T>, deps: RetryDeps): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (attempt > READ_RETRIES || !isTransient(error)) throw error;
      const text = error instanceof Error ? error.message : String(error);
      deps.log(`reading the review's material failed (${text}); trying again (${attempt} of ${READ_RETRIES})`);
      deps.alive?.();
      await (deps.sleep ?? wait)(READ_WAIT_MS);
    }
  }
}
