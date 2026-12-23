import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentStart } from "@/agent/contract.ts";
import { agentFor } from "@/agent/registry.ts";
import { hostGit } from "@/host/host-git.ts";
import { withoutCredentials } from "@/host/no-credentials.ts";
import { TOKEN_NAMES, WITHHELD } from "@/host/withheld.ts";

type Env = Record<string, string>;

const PLACEHOLDERS = Object.fromEntries(TOKEN_NAMES.map((name) => [name, WITHHELD]));
const POLICY = ["ignore_default_excludes=false", "include_only=[]", "experimental_use_profile=false"].map(
  (setting) => `shell_environment_policy.${setting}`,
);

const setting = (argv: string[], name: string) =>
  argv.find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);

/** System is what a system config narrows: the names `inherit` passes on, and `exclude`. */
interface System {
  inherit?: string[];
  exclude?: string[];
}

/**
 * commandEnv is what one of Codex's commands gets, by the order `populate_env` of Codex 0.162.1 applies the policy:
 * what it inherits, the default excludes, `exclude`, then `set`. A `-c` value replaces the system config's, and
 * `include_only` is empty.
 */
function commandEnv(argv: string[], inherited: Env, system: System = {}): Env {
  const given = (name: string) => setting(argv, `shell_environment_policy.${name}`);
  const inherit = given("inherit") === '"all"' ? undefined : system.inherit;
  const exclude = given("exclude") === "[]" ? [] : (system.exclude ?? []);
  const kept = Object.entries(inherited).filter(
    ([name]) => (inherit?.includes(name) ?? true) && !/KEY|SECRET|TOKEN/i.test(name) && !exclude.includes(name),
  );
  const table = setting(argv, "shell_environment_policy.set") ?? "{}";
  const set = [...table.matchAll(/(\w+)=("(?:[^"\\]|\\.)*")/g)].map(([, name, value]) => [name!, JSON.parse(value!)]);
  return Object.fromEntries([...kept, ...set]) as Env;
}

const start = (env?: Env) => {
  const ask = { command: ["codex", "exec"], role: "writer", prompt: "go", cwd: "/w", task: "acme/app#7", model: "m" };
  return agentFor("codex").startRun({ ...(ask as AgentStart), ...(env && { env }) }).argv;
};

/** own runs `check` with `env` added to this process's environment. */
function own(env: Env, check: () => void): void {
  const before = { ...process.env };
  Object.assign(process.env, env);
  try {
    check();
  } finally {
    for (const name of Object.keys(env))
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
  }
}

const GIT = {
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "credential.helper",
  GIT_CONFIG_VALUE_0: "",
  GIT_CONFIG_KEY_1: "core.askPass",
  GIT_CONFIG_VALUE_1: "",
  GIT_CONFIG_NOSYSTEM: "1",
};

test("every step of Codex's environment policy is given, so no config under wboard's can drop a variable", () => {
  const policy = start().filter((part) => part.startsWith("shell_environment_policy."));
  expect(policy.slice(0, -1)).toEqual(POLICY);
});

test("a command gets placeholders, a whole set of git settings, and no other key or token", () => {
  // Made up, and joined so no secret scan takes it for a real one.
  const real = ["gh", "p_", "Zq7".repeat(12)].join("");
  const inherited = { PATH: "/bin", GH_TOKEN: real, NPM_TOKEN: real, API_KEY: real, ...GIT };
  const argv = start(GIT);
  expect(commandEnv(argv, inherited)).toEqual({ PATH: "/bin", ...PLACEHOLDERS, ...GIT });
  // Set again even where nothing is inherited.
  expect(commandEnv(argv, {})).toEqual({ ...PLACEHOLDERS, ...GIT });
  expect(argv.join(" ")).not.toContain("Zq7");
});

test("a narrower system config stays narrow, and everything the host adds still arrives", () => {
  const repo = mkdtempSync(join(tmpdir(), "codex-env-"));
  try {
    expect(hostGit(["init", "-q", repo]).code).toBe(0);
    const host = withoutCredentials(repo);
    const argv = start(host);
    const inherited = { PATH: "/bin", DATABASE_URL: "postgres://db", ...host };
    for (const system of [{ inherit: ["PATH"] }, { exclude: ["DATABASE_URL", ...Object.keys(host)] }]) {
      const got = commandEnv(argv, inherited, system);
      expect(got).toEqual({ PATH: "/bin", ...host });
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("of the person's own git settings only the names go on the command line", () => {
  own({ GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: "Zq7-private" }, () => {
    const argv = start();
    expect(commandEnv(argv, {})).toEqual({ ...PLACEHOLDERS, GIT_CONFIG_KEY_0: "safe.directory" });
    expect(argv.join(" ")).not.toContain("Zq7");
  });
});

test("a git setting named by a URL with a password stays off the command line", () => {
  const key = `url.https://ada:${"Zq7".repeat(8)}@github.com/.insteadOf`;
  const argv = start({ GIT_CONFIG_KEY_0: key });
  expect(commandEnv(argv, {}).GIT_CONFIG_KEY_0).toBe("wboard.withheld");
  expect(argv.join(" ")).not.toContain("Zq7");
});
