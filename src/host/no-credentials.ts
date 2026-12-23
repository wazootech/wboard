import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GIT_FAILED } from "@/core/scm/host-failures.ts";
import { hostGit } from "@/host/host-git.ts";
import { PlanError } from "@/host/plan.ts";

/** Isolate returns the environment that withholds the person's GitHub credentials from a run in `repoDir`. */
export type Isolate = (repoDir: string) => Record<string, string>;

/**
 * WITHHELD stands where a token would. It must not be empty: `gh` then reads the system's keyring, and `gh auth token`
 * prints the person's token.
 */
export const WITHHELD = "withheld-by-wboard";

/**
 * resets empties every credential helper and extra HTTP header the checkout's own settings name, as environment
 * settings, which git reads last. A helper or header for one URL is emptied under its own name too: for a header, git
 * ignores a general setting once it has seen a more specific one. The host's own `GIT_CONFIG_COUNT` entries stay.
 */
function resets(repoDir: string, env: Record<string, string>): Record<string, string> {
  const listed = hostGit(["-C", repoDir, "config", "--list", "--name-only", "-z"], { env });
  // Without the list, a helper for one URL would still answer.
  if (listed.code !== 0)
    throw new PlanError(`could not read the checkout's git settings: ${listed.stderr.trim()}`, GIT_FAILED);
  const named = listed.stdout
    .split("\0")
    .filter((key) => /^(credential\.(.*\.)?helper|http\.(.*\.)?extraheader)$/i.test(key));
  const keys = [...new Set(["credential.helper", "http.extraheader", ...named])];
  const first = Number(process.env.GIT_CONFIG_COUNT) || 0;
  const settings = keys.flatMap((key, i) => [
    [`GIT_CONFIG_KEY_${first + i}`, key],
    [`GIT_CONFIG_VALUE_${first + i}`, ""],
  ]);
  return { ...Object.fromEntries(settings), GIT_CONFIG_COUNT: String(first + keys.length) };
}

/**
 * withoutCredentials keeps a reviewer read-only on a person's host, as it is in the cloud (#256): `gh` gets a token
 * that opens nothing and an empty config, and git reads no global or system config, has the checkout's credential
 * helpers and extra headers emptied, and asks no program for a password. Git over SSH fails at once: `GIT_SSH_COMMAND`
 * wins over `GIT_SSH` and every `core.sshCommand`.
 *
 * This stops mistakes. The run is a program of the person's, so it can unset a variable, ask the keyring itself or run
 * `ssh`. `gh auth token --user <login>` still prints that account's token, and `~/.netrc` still signs git in. A token
 * inside a remote's URL or a `url.*` rewrite in the checkout's settings still works, as do a cookie file or client
 * certificate named there, and a helper or header for one URL that only a worktree sets.
 */
export const withoutCredentials: Isolate = (repoDir) => {
  const dir = join(repoDir, ".git", "wboard", "no-credentials");
  mkdirSync(join(dir, "gh"), { recursive: true });
  const gitconfig = join(dir, "gitconfig");
  // Emptied each time: an earlier reviewer can write here through `git config --global`.
  writeFileSync(gitconfig, "");
  const env = {
    // `gh` takes the first pair for github.com and ghe.com, and the second for GitHub Enterprise Server.
    GH_TOKEN: WITHHELD,
    GITHUB_TOKEN: WITHHELD,
    GH_ENTERPRISE_TOKEN: WITHHELD,
    GITHUB_ENTERPRISE_TOKEN: WITHHELD,
    GH_CONFIG_DIR: join(dir, "gh"),
    GIT_CONFIG_GLOBAL: gitconfig,
    GIT_CONFIG_NOSYSTEM: "1",
    // Settings passed on with `git -c` would be read after the ones below.
    GIT_CONFIG_PARAMETERS: "",
    GIT_TERMINAL_PROMPT: "0",
    // Empty, and not unset: git would otherwise turn to `core.askPass` and `SSH_ASKPASS`.
    GIT_ASKPASS: "",
    // Git runs this through a shell, its own on Windows; `exit 1` ends it before the arguments git appends.
    GIT_SSH_COMMAND: "echo wboard: a reviewer has no git over SSH >&2; exit 1;",
    GCM_INTERACTIVE: "never",
  };
  return { ...env, ...resets(repoDir, env) };
};
