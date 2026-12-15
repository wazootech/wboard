/**
 * loginWithin runs a login lookup for at most `ms` milliseconds. A timeout or a failure calls `warn` and gives "", so
 * the caller carries on without a login.
 */
export async function loginWithin(
  lookup: () => Promise<string>,
  ms: number,
  warn: (message: string) => void,
): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      lookup(),
      new Promise<string>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), ms);
      }),
    ]);
  } catch (error) {
    warn(
      `could not look up your GitHub login, so the page title shows no count: ${error instanceof Error ? error.message : error}`,
    );
    return "";
  } finally {
    clearTimeout(timer);
  }
}
