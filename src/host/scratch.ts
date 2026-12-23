import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * emptyFolders makes a new empty folder for each variable named, such as `TEMP`, and returns the variables pointing at
 * them with what removes them again.
 */
export function emptyFolders(names: readonly string[] = []): { env: Record<string, string>; remove: () => void } {
  const made = names.map((name) => [name, mkdtempSync(join(tmpdir(), "wboard-run-"))] as const);
  const remove = () => {
    for (const [, folder] of made) {
      try {
        rmSync(folder, { recursive: true, force: true });
      } catch {
        // A process the run left behind may still hold a file; the folder stays for the system to clean up.
      }
    }
  };
  return { env: Object.fromEntries(made), remove };
}
