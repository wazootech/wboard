import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Findings stay on the machine (#256). A reviewer run's findings are kept in the checkout's `.git` folder, which git
 * never commits, and read back only for the fixer whose run names that reviewer.
 */

/** FindingsStore keeps a reviewer run's findings for a fixer on the same host. */
export interface FindingsStore {
  save(repoDir: string, run: string, findings: string): void;
  load(repoDir: string, run: string): string | undefined;
}

/** RUN_ID matches a run ID that may name a file; IDs come from the server, so each is checked first. */
export const RUN_ID = /^[A-Za-z0-9_-]{1,100}$/;

const fileFor = (repoDir: string, run: string): string => {
  if (!RUN_ID.test(run)) throw new Error(`not a run ID: ${run.slice(0, 40)}`);
  return join(repoDir, ".git", "wboard", "findings", `${run}.txt`);
};

/** fileFindings keeps findings in files under each checkout's `.git/wboard/findings/`. */
export const fileFindings: FindingsStore = {
  save(repoDir, run, findings) {
    const file = fileFor(repoDir, run);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, findings, "utf8");
  },
  load(repoDir, run) {
    try {
      return readFileSync(fileFor(repoDir, run), "utf8");
    } catch {
      return undefined;
    }
  },
};
