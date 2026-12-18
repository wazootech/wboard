import type { BackendAdapter } from "@/backend/contract.ts";

/** StopFailure is why stopping a backend session failed. */
export interface StopFailure {
  error: unknown;
}

/**
 * stopSession stops a backend session and returns why it failed, or undefined once stopped, even when the adapter
 * throws before it awaits.
 */
export const stopSession = (adapter: BackendAdapter, nativeId: string): Promise<StopFailure | undefined> =>
  Promise.resolve()
    .then(() => adapter.stop(nativeId))
    .then(
      () => undefined,
      (error: unknown) => ({ error }),
    );
