import { TOKEN_NAMES, WITHHELD } from "@/core/withheld.ts";

/**
 * The environment of the commands Codex runs (#399). Codex builds it in this order (`protocol/src/shell_environment.rs`,
 * `populate_env`): what it inherits, its default excludes (`*KEY*`, `*SECRET*`, `*TOKEN*`), `exclude`, `set`, then
 * `include_only`. The person's own config is not read, but system config is, so each step is given here, and what a
 * command must keep is set again. Managed config still overrides all of it.
 */

const POLICY = [
  'inherit="all"',
  // Partial: it goes by name, so a secret under another name still reaches a command.
  "ignore_default_excludes=false",
  // These two also replace a lower layer's `filters`.
  "exclude=[]",
  "include_only=[]",
  "experimental_use_profile=false",
];

// The host's git settings, and the names of the person's own: git fails on every command when its count of settings is
// there and one of their names is not.
const HOSTS = /^GIT_CONFIG_/i;
const GIT_KEY = /^GIT_CONFIG_KEY_\d+$/i;

// A setting's name can hold a URL with a password, which must not go on a command line.
const CREDENTIAL_URL = /:\/\/[^/]*@/;

type Env = Readonly<Record<string, string | undefined>>;

const named = (env: Env, pattern: RegExp) =>
  Object.entries(env).filter((e): e is [string, string] => pattern.test(e[0]) && e[1] !== undefined);

/**
 * codexEnvSettings are the `-c` values of the policy. `own` is the environment Codex inherits from this process, and
 * `host` what the host adds for the run. Of the person's values only setting names go on the command line.
 */
export function codexEnvSettings(own: Env, host: Env = {}): string[] {
  const keys = named({ ...own, ...host }, GIT_KEY).map(([name, key]) => [
    name,
    CREDENTIAL_URL.test(key) ? "wboard.withheld" : key,
  ]);
  // `gh` asks the system keyring for the person's token when these are empty or missing. This stops mistakes, not a
  // program that asks the keyring itself.
  const tokens = TOKEN_NAMES.map((name) => [name, WITHHELD]);
  const set = Object.fromEntries([...tokens, ...named(host, HOSTS), ...keys]) as Record<string, string>;
  const table = Object.entries(set).map(([name, value]) => `${name}=${JSON.stringify(value)}`);
  return [...POLICY, `set={${table.join(",")}}`].map((setting) => `shell_environment_policy.${setting}`);
}
