import { expect, test } from "bun:test";
import type { AgentStart } from "@/agent/contract.ts";
import { agentFor } from "@/agent/registry.ts";
import { hostWorld } from "./fixtures/host-world.ts";

type Env = Record<string, string>;

const NAMES = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];
const PLACEHOLDERS = Object.fromEntries(NAMES.map((name) => [name, "withheld-by-wboard"]));
const COMMAND = ["codex", "exec"];

const setting = (argv: string[], name: string) =>
  argv.find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);

/**
 * commandEnv is what one of Codex's commands gets, by the order `populate_env` of Codex 0.162.1 applies the policy:
 * everything inherited, then the default excludes, then `set`. wboard gives no `exclude` or `include_only`.
 */
function commandEnv(argv: string[], inherited: Env): Env {
  const filtered = setting(argv, "shell_environment_policy.ignore_default_excludes") === "false";
  const kept = Object.entries(inherited).filter(([name]) => !filtered || !/KEY|SECRET|TOKEN/i.test(name));
  const table = setting(argv, "shell_environment_policy.set") ?? "{}";
  const set = [...table.matchAll(/(\w+)=("(?:[^"\\]|\\.)*")/g)].map(([, name, value]) => [name!, JSON.parse(value!)]);
  return Object.fromEntries([...kept, ...set]) as Env;
}

const start = (env?: Env) => {
  const ask = { command: COMMAND, role: "writer", prompt: "go", cwd: "/w", task: "acme/app#7", model: "m" };
  return agentFor("codex").startRun({ ...(ask as AgentStart), ...(env && { env }) }).argv;
};

const GIT = {
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "credential.helper",
  GIT_CONFIG_VALUE_0: "",
  GIT_CONFIG_KEY_1: "core.askPass",
  GIT_CONFIG_VALUE_1: "",
};

test("a command gets placeholders, a whole set of git settings, and no other key or token", () => {
  // Made up, and joined so no secret scan takes it for a real one.
  const real = ["gh", "p_", "Zq7".repeat(12)].join("");
  const inherited = { PATH: "/bin", GH_TOKEN: real, NPM_TOKEN: real, API_KEY: real, ...GIT };
  const argv = start(GIT);
  expect(commandEnv(argv, inherited)).toEqual({ PATH: "/bin", ...PLACEHOLDERS, ...GIT });
  expect(argv.join(" ")).not.toContain("Zq7");
});

test("git settings the person's own environment holds are set again too", () => {
  process.env.GIT_CONFIG_KEY_0 = "safe.directory";
  try {
    expect(commandEnv(start(), {})).toMatchObject({ GIT_CONFIG_KEY_0: "safe.directory" });
  } finally {
    delete process.env.GIT_CONFIG_KEY_0;
  }
});

test("a git setting named by a URL with a password stays off the command line", () => {
  const key = `url.https://ada:${"Zq7".repeat(8)}@github.com/.insteadOf`;
  const argv = start({ GIT_CONFIG_KEY_0: key });
  expect(commandEnv(argv, {}).GIT_CONFIG_KEY_0).toBe("wboard.withheld");
  expect(argv.join(" ")).not.toContain("Zq7");
});

test("the host hands the adapter what it adds to a run's environment", async () => {
  let ran: string[] = [];
  const world = hostWorld(
    () => "",
    {},
    { codex: COMMAND },
    () => ({
      report: () => {},
      confirm: async () => true,
      isolate: () => ({ GIT_CONFIG_KEY_0: "credential.helper" }),
      process: (argv) => ((ran = argv), { done: Promise.resolve({ code: 0, stdout: "", stderr: "" }), kill: () => {} }),
    }),
  );
  const run = { type: "run", id: "hr_1", task: "acme/app#7", harness: "codex", by: "ada" } as const;
  const pullRequest = "https://github.com/acme/app/pull/9";
  world.deliver({
    ...run,
    role: { kind: "reviewer", pullRequest, round: 1, maxRounds: 3 },
    model: "m",
    budgetCents: 500,
  });
  await world.settle();
  expect(commandEnv(ran, {}).GIT_CONFIG_KEY_0).toBe("credential.helper");
});
