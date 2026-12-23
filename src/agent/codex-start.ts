import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { codexCommand } from "@/agent/codex-command.ts";
import { codexEnvSetting } from "@/agent/codex-env.ts";
import type { AgentCommand, AgentStart } from "@/agent/contract.ts";

/**
 * How wboard starts a headless Codex run (#399). Flags and keys are those of Codex CLI 0.162.1. The person's own config
 * is not read, the sandbox follows the role, and the prompt goes on stdin. No flag stops the system or managed config,
 * or its MCP servers, from loading.
 */

// Each of these runs something outside the sandbox or reaches the network: hooks, connectors, plugins, a browser.
const OFF = [
  "hooks",
  "apps",
  "plugins",
  "remote_plugin",
  "browser_use",
  "browser_use_external",
  "computer_use",
  "in_app_browser",
  "image_generation",
  // Runs the person's shell startup files and replays what they export, past the filter below.
  "shell_snapshot",
  "skill_mcp_dependency_install",
];

const SETTINGS = [
  // Without it, Windows has no sandbox and `workspace-write` falls back to read-only; never the elevated one.
  'windows.sandbox="unelevated"',
  // macOS and Linux sandboxes then block the network. The unelevated Windows one only sets proxy variables and command
  // stubs, which a program can ignore, so it protects nothing there.
  "sandbox_workspace_write.network_access=false",
  "sandbox_workspace_write.writable_roots=[]",
  "sandbox_workspace_write.exclude_slash_tmp=true",
  'web_search="disabled"',
  "notify=[]",
  // Keeps variables named *KEY*, *SECRET* or *TOKEN* from Codex's commands, but for those `codexEnvSetting` sets again.
  // Partial: other names still reach them.
  "shell_environment_policy.ignore_default_excludes=false",
  // A login shell loads the person's profile, which can export those variables again.
  "allow_login_shell=false",
  ...OFF.map((feature) => `features.${feature}=false`),
];

// Codex does not read the AGENTS.md of a folder it does not trust, so a run that writes is told to. A reviewer is not:
// the branch it reviews must not steer its own review.
const AGENTS = "If this repository has an AGENTS.md, read it first and follow it.\n\n";

const real = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};

/**
 * untrusted marks the run's folder as one Codex does not trust. Without an entry, Codex writes "trusted" into the
 * person's config for a folder it may write, and then loads the `.codex` config the folder holds.
 */
function untrusted(cwd: string): string {
  const paths = new Set([resolve(cwd), real(resolve(cwd))]);
  const entries = [...paths].map((path) => `${JSON.stringify(path)}={trust_level="untrusted"}`);
  return `projects={${entries.join(",")}}`;
}

/** startCodex builds the command of one run from the person's entry, or refuses the entry. */
export function startCodex(start: AgentStart): AgentCommand {
  const { args, given, input } = codexCommand(start);
  const sandbox = start.role === "reviewer" ? "read-only" : "workspace-write";
  for (const flag of ["--json", "--ignore-user-config", "--ignore-rules"]) if (!given.has(flag)) args.push(flag);
  if (!given.has("--sandbox")) args.push("--sandbox", sandbox);
  if (!given.has("--model")) args.push("-m", start.model);
  const env = codexEnvSetting({ ...process.env, ...start.env });
  for (const setting of [...SETTINGS, env, untrusted(start.cwd)]) args.push("-c", setting);
  return {
    argv: [...args, "-"],
    input: start.role === "reviewer" ? input : AGENTS + input,
    // Codex changes permissions under every writable folder, and a full temp folder stalls a run for many minutes.
    emptyFolders: ["TEMP", "TMP", "TMPDIR"],
  };
}
