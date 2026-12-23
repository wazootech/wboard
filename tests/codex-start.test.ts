import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { agentFor } from "@/agent/registry.ts";
import type { AgentStart } from "@/agent/contract.ts";
import { failureSaid } from "@/host/failures.ts";
import { REASON_MAX } from "@/presence/run-wire.ts";
import { hostWorld } from "./fixtures/host-world.ts";

const README = ["codex", "exec", "--sandbox", "workspace-write", "{prompt}"];
const ASK = { prompt: "go", cwd: "/w/app", task: "acme/app#7", model: "model-a" } as const;

const start = (command: string[], role: AgentStart["role"] = "writer") =>
  agentFor("codex").startRun({ ...ASK, command, role });

const OFF = ["hooks", "apps", "plugins", "remote_plugin", "browser_use", "browser_use_external", "computer_use"];

const SETTINGS = [
  'windows.sandbox="unelevated"',
  "sandbox_workspace_write.network_access=false",
  "sandbox_workspace_write.writable_roots=[]",
  "sandbox_workspace_write.exclude_slash_tmp=true",
  'web_search="disabled"',
  "notify=[]",
  "shell_environment_policy.ignore_default_excludes=false",
  "allow_login_shell=false",
  ...[...OFF, "in_app_browser", "image_generation", "shell_snapshot", "skill_mcp_dependency_install"].map(
    (f) => `features.${f}=false`,
  ),
];

/** settings are the `-c` values of a command line. */
const settings = (argv: string[]) => argv.filter((_, i) => argv[i - 1] === "-c");

test("the README's entry starts a sandboxed run with the prompt on stdin and its own temp folders", () => {
  const { argv, input, emptyFolders } = start(README);
  expect(argv.slice(0, 4)).toEqual(["codex", "exec", "--sandbox", "workspace-write"]);
  expect(argv.slice(4, 9)).toEqual(["--json", "--ignore-user-config", "--ignore-rules", "-m", "model-a"]);
  expect(argv.at(-1)).toBe("-");
  expect(input).toEndWith("\n\ngo");
  expect(input).toContain("AGENTS.md");
  expect(emptyFolders).toEqual(["TEMP", "TMP", "TMPDIR"]);
  expect(settings(argv).filter((setting) => !/^(projects|shell_environment_policy\.set)=/.test(setting))).toEqual(
    SETTINGS,
  );
});

test("the role sets the sandbox, whatever the entry says", () => {
  const modes = (command: string[]) =>
    (["writer", "fixer", "reviewer"] as const).map((role) => {
      const { argv } = start(command, role);
      return argv[argv.indexOf("--sandbox") + 1];
    });
  const expected = ["workspace-write", "workspace-write", "read-only"];
  expect(modes(README)).toEqual(expected);
  expect(modes(["codex", "exec"])).toEqual(expected);
  expect(start(["codex", "exec", "--sandbox=read-only"]).argv).toContain("--sandbox=workspace-write");
  expect(start(README, "reviewer").input).toBe("go");
});

test("the run's folder is marked untrusted, so Codex saves no trust and loads no config from it", () => {
  const entry = `${JSON.stringify(resolve("/w/app"))}={trust_level="untrusted"}`;
  expect(settings(start(README).argv)).toContain(`projects={${entry}}`);
});

test("a folder reached through a link is marked untrusted under both its paths", () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codex-trust-")));
  const target = join(root, "target");
  const link = join(root, "link");
  mkdirSync(target);
  // A junction needs no rights on Windows; elsewhere the type is ignored.
  symlinkSync(target, link, "junction");
  const { argv } = agentFor("codex").startRun({ ...ASK, cwd: link, command: README, role: "writer" });
  const entries = [link, target].map((path) => `${JSON.stringify(path)}={trust_level="untrusted"}`);
  expect(settings(argv)).toContain(`projects={${entries.join(",")}}`);
  rmSync(root, { recursive: true, force: true });
});

test("the model is wboard's, and words around {prompt} stay", () => {
  const { argv, input } = start(["codex", "exec", "-m", "gpt-mine", "Task: {prompt}"], "reviewer");
  expect(argv).toContain("model-a");
  expect(argv).not.toContain("gpt-mine");
  expect(input).toBe("Task: go");
});

const REFUSED: string[][] = [
  ["--dangerously-bypass-approvals-and-sandbox"],
  ["--yolo"],
  ["-m", "--yolo"],
  ["--dangerously-bypass-hook-trust"],
  ["--approve-for-me"],
  ["--full-auto"],
  ["--sandbox", "danger-full-access"],
  ["--sandbox=danger-full-access"],
  ["-sdanger-full-access"],
  ["-c", "sandbox_workspace_write.network_access=true"],
  ["-csandbox_mode=danger-full-access"],
  ["--config=approval_policy=never"],
  ["--profile", "mine"],
  ["-p", "mine"],
  ["--enable", "apps"],
  ["--disable", "windows_sandbox"],
  ["--add-dir", "/"],
  ["--cd", "/elsewhere"],
  ["--worktree"],
  ["-o", "/tmp/last.txt"],
  ["resume"],
  ["--color", "{prompt}"],
  ["--json=x"],
  ["{prompt}", "{prompt}"],
];

test("a flag that could loosen the run is refused by name, not dropped", () => {
  for (const flags of REFUSED) {
    expect(() => start(["codex", "exec", ...flags])).toThrow("in host.runs.codex");
  }
  expect(() => start(["codex", "--yolo", "exec"])).toThrow("must run `codex exec`");
});

test("a refusal reaches the board whole, without the value refused", () => {
  const secret = ["sk", "-", "Zq7".repeat(12)].join("");
  for (const flags of [["-c", `model_providers.x.key=${secret}`], [`--${"x".repeat(200)}=${secret}`]]) {
    let caught: unknown;
    try {
      start(["codex", "exec", ...flags]);
    } catch (error) {
      caught = error;
    }
    const said = failureSaid("hr_1", caught, () => {});
    expect(said).toStartWith("wboard refuses ");
    expect(said).not.toContain("Zq7");
    expect(said.length).toBeLessThanOrEqual(REASON_MAX);
  }
});

test("a host told to run a refused entry ends the run with the sentence and starts nothing", async () => {
  let started = 0;
  const world = hostWorld(
    () => "",
    {},
    { codex: ["codex", "exec", "--yolo"] },
    () => ({
      report: () => {},
      process: () => ((started += 1), { done: Promise.resolve({ code: 0, stdout: "", stderr: "" }), kill: () => {} }),
    }),
  );
  const run = { type: "run", id: "hr_1", task: "acme/app#7", harness: "codex", by: "ada" } as const;
  world.deliver({ ...run, role: { kind: "writer" }, model: "model-a", budgetCents: 500 });
  await world.settle();
  expect(started).toBe(0);
  expect(JSON.parse(world.toServer.at(-1) ?? "{}")).toMatchObject({
    failed: true,
    reason: expect.stringContaining("wboard refuses --yolo"),
  });
});
