import { GitHubUnavailable } from "@/presence/unavailable.ts";

/** Remembered runs `check` for `key`, unless a failure of it is still within its pause. */
export type Remembered = <T>(key: string, check: () => Promise<T>) => Promise<T>;

/**
 * rememberFailures keeps a check GitHub did not answer for its pause, and throws it again without asking: asking on
 * keeps a rate limit going. It only ever throws, so it lets nobody in, and the first answer ends it.
 */
export function rememberFailures(now: () => number): Remembered {
  const failures = new Map<string, { until: number; error: GitHubUnavailable }>();
  return async (key, check) => {
    const held = failures.get(key);
    if (held && now() < held.until) throw held.error;
    try {
      const answer = await check();
      failures.delete(key);
      return answer;
    } catch (error) {
      if (error instanceof GitHubUnavailable) {
        for (const [old, failure] of failures) if (now() >= failure.until) failures.delete(old);
        failures.set(key, { until: now() + error.retryAfter * 1000, error });
      }
      throw error;
    }
  };
}
