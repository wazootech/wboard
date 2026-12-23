import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withoutCredentials, WITHHELD } from "@/host/no-credentials.ts";
import { git } from "./fixtures/reviewer-repo.ts";

// Real git is slow to start on Windows.
setDefaultTimeout(60_000);

const URL = "https://example.invalid/a/b.git";
/** HELPER is a credential helper that answers with a word that is no token. */
const HELPER = "!f() { echo username=u; echo password=from-helper; }; f";

let dir: string;
const before = { ...process.env };
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wboard-no-token-"));
  git(dir, "init", "--quiet");
});
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
  Object.assign(process.env, before);
  rmSync(dir, { recursive: true, force: true });
});

/** asked is what git, in the run's environment, answers when it needs a password. */
function asked(env: Record<string, string>, url = URL): string {
  const input = `url=${url}\n\n`;
  const run = { ...process.env, ...env };
  return spawnSync("git", ["-C", dir, "credential", "fill"], { env: run, input, encoding: "utf8" }).stdout;
}

/** A fake `gh`, which takes a token as `gh` does: from its variables, and from the keyring when they are empty. */
const GH = `const [first, second] = process.argv.slice(1);
process.stdout.write(process.env[first] || process.env[second] || "from-keyring");`;

test("gh finds a placeholder, never an empty token that sends it to the keyring", () => {
  const env = { ...process.env, ...withoutCredentials(dir) };
  for (const pair of [
    ["GH_TOKEN", "GITHUB_TOKEN"],
    ["GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"],
  ])
    expect(spawnSync(process.execPath, ["-e", GH, ...pair], { env, encoding: "utf8" }).stdout).toBe(WITHHELD);
});

test.each([
  ["credential.helper"],
  ["credential.https://example.invalid.helper"],
  ["credential.https://example.invalid/a.helper"],
])("a helper the checkout names as %s does not answer", (key) => {
  git(dir, "config", key, HELPER);
  expect(asked({})).toContain("password=from-helper");
  expect(asked(withoutCredentials(dir))).not.toContain("from-helper");
});

test("a helper from a file the checkout includes does not answer", () => {
  writeFileSync(join(dir, "more"), `[credential "https://example.invalid"]\n\thelper = "${HELPER}"\n`);
  git(dir, "config", "include.path", "../more");
  expect(asked({})).toContain("password=from-helper");
  expect(asked(withoutCredentials(dir))).not.toContain("from-helper");
});

test("no program is asked for a password", () => {
  const marker = join(dir, "asked").replaceAll("\\", "/");
  const program = join(dir, "askpass");
  writeFileSync(program, `#!/bin/sh\necho x > '${marker}'\necho from-askpass\n`, { mode: 0o755 });
  git(dir, "config", "core.askPass", program.replaceAll("\\", "/"));
  process.env.SSH_ASKPASS = program;
  expect(asked(withoutCredentials(dir))).not.toContain("from-askpass");
  expect(existsSync(marker)).toBe(false);
});

test("extra headers are emptied, for every URL the checkout names", () => {
  git(dir, "config", "http.extraheader", "x-a: one");
  git(dir, "config", "http.https://example.invalid/.extraheader", "x-b: two");
  const env = { ...process.env, ...withoutCredentials(dir) };
  for (const url of [URL, "https://elsewhere.invalid/"]) {
    const got = spawnSync("git", ["-C", dir, "config", "--get-urlmatch", "http.extraheader", url], {
      env,
      encoding: "utf8",
    });
    expect(got.stdout.trim()).toBe("");
  }
});

test("the host's own settings from the environment stay, and its helper is emptied too", () => {
  Object.assign(process.env, {
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "user.name",
    GIT_CONFIG_VALUE_0: "kept",
    GIT_CONFIG_KEY_1: "credential.https://example.invalid.helper",
    GIT_CONFIG_VALUE_1: HELPER,
    GIT_CONFIG_PARAMETERS: `'credential.helper'='${HELPER.replaceAll("'", "")}'`,
  });
  const env = withoutCredentials(dir);
  const name = spawnSync("git", ["-C", dir, "config", "user.name"], {
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
  expect(name.stdout.trim()).toBe("kept");
  expect(asked(env)).not.toContain("from-helper");
});
