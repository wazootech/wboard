import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Isolate returns the environment that withholds the person's GitHub credentials from a run in `repoDir`. */
export type Isolate = (repoDir: string) => Record<string, string>;

/**
 * withoutCredentials keeps a reviewer read-only on a person's host, as it is in the cloud (#256): `gh` reads an empty
 * config, and git reads no global or system config, so no credential helper answers and nothing prompts. An SSH key
 * the person's agent offers is out of its reach, so the reviewer's goal still tells it to change nothing.
 */
export const withoutCredentials: Isolate = (repoDir) => {
  const dir = join(repoDir, ".git", "wboard", "no-credentials");
  mkdirSync(join(dir, "gh"), { recursive: true });
  const gitconfig = join(dir, "gitconfig");
  if (!existsSync(gitconfig)) writeFileSync(gitconfig, "");
  return {
    GH_TOKEN: "",
    GITHUB_TOKEN: "",
    GH_CONFIG_DIR: join(dir, "gh"),
    GIT_CONFIG_GLOBAL: gitconfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
  };
};
