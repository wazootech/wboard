import { TOKEN_NAMES, WITHHELD } from "@/host/withheld.ts";

/**
 * The environment of the commands Codex runs (#399). Codex builds it in this order (`protocol/src/shell_environment.rs`,
 * `populate_env`): what it inherits, its default excludes (`*KEY*`, `*SECRET*`, `*TOKEN*`), `exclude`, `set`, then
 * `include_only`. The person's own config is not read, but system config is. Its `inherit` and `exclude` are left to
 * it, so wboard never widens a narrower choice there, and everything the host adds for the run is in `set`, after
 * both. Managed config still overrides all of it.
 */

const POLICY = [
  // Partial: it goes by name, so a secret under another name still reaches a command.
  "ignore_default_excludes=false",
  // Applied after `set`, so a lower layer's could drop what is set there. Giving it also drops a lower layer's
  // `filters`, its excludes too: Codex cannot mix the two forms.
  "include_only=[]",
  "experimental_use_profile=false",
];

// The names of the person's own git settings are set again: git fails on every command when its count of settings is
// there and one of their names is not.
const GIT_KEY = /^GIT_CONFIG_KEY_\d+$/i;

// A setting's name can hold a URL with a password, which must not go on a command line.
const CREDENTIAL_URL = /:\/\/[^/]*@/;

type Env = Readonly<Record<string, string | undefined>>;

/**
 * codexEnvSettings are the `-c` values of the policy. `own` is the environment Codex inherits from this process, and
 * `host` what the host adds for the run: placeholders, paths and fixed git settings, never a secret, as all of it goes
 * on the command line. Of the person's values only setting names do.
 */
export function codexEnvSettings(own: Env, host: Readonly<Record<string, string>> = {}): string[] {
  const keys = Object.entries({ ...own, ...host })
    .filter((e): e is [string, string] => GIT_KEY.test(e[0]) && e[1] !== undefined)
    .map(([name, key]) => [name, CREDENTIAL_URL.test(key) ? "wboard.withheld" : key]);
  // `gh` asks the system keyring for the person's token when these are empty or missing. This stops mistakes, not a
  // program that asks the keyring itself.
  const tokens = TOKEN_NAMES.map((name) => [name, WITHHELD]);
  const set: Record<string, string> = { ...host, ...Object.fromEntries([...tokens, ...keys]) };
  const table = Object.entries(set).map(([name, value]) => `${name}=${JSON.stringify(value)}`);
  return [...POLICY, `set={${table.join(",")}}`].map((setting) => `shell_environment_policy.${setting}`);
}
