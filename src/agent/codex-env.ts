/**
 * The environment of the commands Codex runs (#399). Codex's filter drops every `*KEY*`, `*SECRET*` and `*TOKEN*`
 * variable, then applies `shell_environment_policy.set` (`protocol/src/shell_environment.rs`, `populate_env`), so what
 * a command still needs under such a name is set again there.
 */

// `gh` asks the system keyring for the person's token when these are empty or missing, so each holds a value that signs
// nobody in. This stops mistakes, not a program that asks the keyring itself.
const GH_TOKENS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];
const PLACEHOLDER = "withheld-by-wboard";

// Git fails on every command when its count of these settings is there and one of their names is not.
const GIT_KEY = /^GIT_CONFIG_KEY_\d+$/i;

// A setting's name can hold a URL with a password, which must not go on a command line.
const CREDENTIAL_URL = /:\/\/[^/]*@/;

/** codexEnvSetting is the `-c` value that sets those variables, from the environment Codex itself is given. */
export function codexEnvSetting(env: Readonly<Record<string, string | undefined>>): string {
  const keys = Object.entries(env)
    .filter((entry): entry is [string, string] => GIT_KEY.test(entry[0]) && entry[1] !== undefined)
    .map(([name, key]) => [name, CREDENTIAL_URL.test(key) ? "wboard.withheld" : key]);
  const set = [...GH_TOKENS.map((name) => [name, PLACEHOLDER]), ...keys];
  return `shell_environment_policy.set={${set.map(([name, value]) => `${name}=${JSON.stringify(value)}`).join(",")}}`;
}
