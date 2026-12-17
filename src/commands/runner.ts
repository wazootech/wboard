import { existsSync } from "node:fs";
import { assignIfFree, machineName } from "@/commands/claim.ts";
import { loadConfig } from "@/config/load.ts";
import { ConfigError } from "@/config/parse.ts";
import type { Config } from "@/config/types.ts";
import { githubToken } from "@/github/client.ts";
import { createPresenceClient, type PresenceClient } from "@/presence/client.ts";
import type { StartMessage } from "@/presence/runners.ts";
import { connectRunner } from "@/runner/connect.ts";
import { ensureWorktree, execSync, spawnDetached, type Exec, type Spawn } from "@/runner/launch.ts";
import { planLaunch } from "@/runner/plan.ts";

/** StartDeps is what handling a start touches, replaceable in tests. */
export interface StartDeps {
  config: Config;
  machine: string;
  /** The login this runner signed in as; starts from anyone else are refused. */
  login: string;
  presence: PresenceClient;
  exec: Exec;
  spawn: Spawn;
  exists: (path: string) => boolean;
  assign: (task: string) => Promise<string | undefined>;
  log: (line: string) => void;
}

/** handleStart claims the task, prepares its worktree, and launches the harness. It returns what happened. */
export async function handleStart(message: StartMessage, deps: StartDeps): Promise<string> {
  if (message.by !== deps.login) return `refused a start from ${message.by || "someone else"}`;
  const runner = deps.config.runner;
  if (!runner) return "refused: this machine has no runner config";
  try {
    const launch = planLaunch(
      { org: deps.config.org, runner, machine: deps.machine },
      message,
      deps.exists,
      Date.now(),
    );
    await deps.presence.put({
      task: launch.task,
      session: launch.session,
      harness: launch.harness,
      agent: launch.env.WBOARD_AGENT,
      machine: deps.machine,
      activity: "claimed",
      note: `starting ${launch.harness} on ${deps.machine}`,
    });
    const warning = await deps.assign(launch.task);
    if (warning) deps.log(warning);
    ensureWorktree(launch, deps.exec, deps.exists);
    deps.spawn(launch.argv, launch.worktree, launch.env);
    return `started ${launch.harness} on ${launch.task} in ${launch.worktree}`;
  } catch (error) {
    return `could not start ${message.task}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** runner registers this machine with the presence server and starts sessions when asked, until stopped. */
export async function runner(options: { config?: string }): Promise<void> {
  const { config } = loadConfig(options.config);
  if (!config.server) throw new ConfigError("wboard.yml has no server; a runner needs one");
  if (!config.runner) throw new ConfigError("wboard.yml has no runner section");
  const token = githubToken();
  const presence = createPresenceClient(config.server, token);
  const login = (await presence.whoami()).login;
  const machine = machineName();
  const log = (line: string) => process.stdout.write(`${new Date().toISOString()} ${line}\n`);
  const deps: StartDeps = {
    config,
    machine,
    login,
    presence,
    exec: execSync,
    spawn: spawnDetached,
    exists: existsSync,
    assign: (task) => assignIfFree(token, task, login),
    log,
  };
  const harnesses = Object.keys(config.runner.harnesses);
  connectRunner(
    config.server,
    token,
    { machine, harnesses },
    {
      onRegistered: (id) => log(`registered as ${id}: ${machine} (${harnesses.join(", ")}) for ${login}`),
      onStart: (message) => void handleStart(message, deps).then(log),
      onClosed: (reason) => log(`disconnected (${reason}); retrying in 5s`),
    },
  );
}
