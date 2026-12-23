import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Isolate returns the environment that withholds the person's GitHub credentials from a run in `repoDir`. */
export type Isolate = (repoDir: string) => Record<string, string>;

/**
 * withoutCredentials keeps a reviewer read-only on a person's host, as it is in the cloud (#256): `gh` reads an empty
 * config, and git reads no global or system config, so no credential helper answers and nothing prompts. Git over SSH
 * fails at once: `GIT_SSH_COMMAND` wins over `GIT_SSH` and every `core.sshCommand`. This stops mistakes, not an agent
 * that works around it, by unsetting the variable or running `ssh` itself.
 */
export const withoutCredentials: Isolate = (repoDir) => {
  const dir = join(repoDir, ".git", "wboard", "no-credentials");
  mkdirSync(join(dir, "gh"), { recursive: true });
  const gitconfig = join(dir, "gitconfig");
  // Emptied each time: an earlier reviewer can write here through `git config --global`.
  writeFileSync(gitconfig, "");
  return {
    GH_TOKEN: "",
    GITHUB_TOKEN: "",
    GH_CONFIG_DIR: join(dir, "gh"),
    GIT_CONFIG_GLOBAL: gitconfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    // Git runs this through a shell, its own on Windows; `exit 1` ends it before the arguments git appends.
    GIT_SSH_COMMAND: "echo wboard: a reviewer has no git over SSH >&2; exit 1;",
    GIT_SSH_VARIANT: "ssh",
    GCM_INTERACTIVE: "never",
  };
};
