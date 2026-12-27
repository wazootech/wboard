import { existsSync } from "node:fs";
import { assignIfFree, machineName } from "@/commands/claim.ts";
import { loadConfig } from "@/config/load.ts";
import { ConfigError } from "@/config/parse.ts";
import type { Config } from "@/config/types.ts";
import { githubToken } from "@/github/client.ts";
import { githubChangeOpener } from "@/github/open-change.ts";
import { createPresenceClient, type PresenceClient } from "@/presence/client.ts";
import type { StartMessage } from "@/presence/runners.ts";
import { connectHost } from "@/host/connect.ts";
import { ensureWorktree, execSync, spawnDetached, type Exec, type Spawn } from "@/host/launch.ts";
import { planLaunch } from "@/host/plan.ts";
import { fileFindings } from "@/host/findings.ts";
import { withoutCredentials } from "@/host/no-credentials.ts";
import { runProcess, type Running } from "@/host/headless.ts";
import { reviewClone } from "@/host/review-clone.ts";
import { keepingAwake } from "@/host/keep-awake.ts";
import { handleRun, stopRun } from "@/host/run.ts";
import { gitShow } from "@/host/role-instructions.ts";
import { runLine } from "@/host/run-line.ts";
import { SeenRuns, seenFile } from "@/host/seen.ts";
import { LiveAgents } from "@/host/live-agents.ts";
import { openRuns } from "@/host/open-runs.ts";
import type { Fetch } from "@/core/fetch.ts";
import { githubSource, offlineDirectory } from "@/github/review-source.ts";

/** StartDeps is what handling a start touches, replaceable in tests. */
export interface StartDeps {
  config: Config;
  machine: string;
  /** The login this host signed in as; starts from anyone else are refused. */
  login: string;
  presence: PresenceClient;
  exec: Exec;
  spawn: Spawn;
  /** agents knows which agents still run in a work folder (#542). */
  agents?: LiveAgents;
  exists: (path: string) => boolean;
  assign: (task: string) => Promise<string | undefined>;
  log: (line: string) => void;
}

/** aliasNotices says which old names a host was started with, so their use can be counted before they are removed. */
export function aliasNotices(command?: boolean, key?: boolean): string[] {
  const notices: string[] = [];
  if (command)
    notices.push("alias used: `wboard runner` is now `wboard host`; the old command goes in a later release");
  if (key)
    notices.push("alias used: the `runner:` section of wboard.yml is now `host:`; the old key goes in a later release");
  return notices;
}

/** handleStart claims the task, prepares its worktree, and launches the harness. It returns what happened. */
export async function handleStart(message: StartMessage, deps: StartDeps): Promise<string> {
  if (message.by !== deps.login) return `refused a start from ${message.by || "someone else"}`;
  const section = deps.config.host;
  if (!section) return "refused: this machine has no host config";
  try {
    const launch = planLaunch(
      { org: deps.config.org, host: section, machine: deps.machine },
      message,
      deps.exists,
      Date.now(),
    );
    deps.agents?.refuse(launch.worktree);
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

/**
 * host registers this machine with the presence server and starts sessions when asked, until stopped. `alias` is true
 * when it was started as the old `wboard runner`; that and a `runner:` config section are logged so removing them
 * after one release is measurable (#190). The command's notice comes before the config is read, so a service unit that
 * fails on its config or its server is still counted; the notices go to stdout, so the machine's service log holds them.
 */
export async function host(options: { config?: string; alias?: boolean }): Promise<void> {
  const log = (line: string) => process.stdout.write(`${new Date().toISOString()} ${line}\n`);
  for (const line of aliasNotices(options.alias, false)) log(line);
  const { config } = loadConfig(options.config);
  for (const line of aliasNotices(false, config.hostFromAlias)) log(line);
  if (!config.server) throw new ConfigError("wboard.yml has no server; a host needs one");
  if (!config.host) throw new ConfigError("wboard.yml has no host section");
  const token = githubToken();
  const presence = createPresenceClient(config.server, token);
  const login = (await presence.whoami()).login;
  const machine = machineName();
  const deps: StartDeps = {
    config,
    machine,
    login,
    presence,
    exec: execSync,
    spawn: spawnDetached,
    agents: new LiveAgents(),
    exists: existsSync,
    assign: (task) => assignIfFree(token, task, login),
    log,
  };
  const harnesses = Object.keys(config.host.harnesses);
  const runs = Object.keys(config.host.runs ?? {});
  const running = new Map<string, Running>();
  const github: Fetch = (url, init) => fetch(url, init);
  const stopped = new Map<string, boolean>();
  const runDeps = {
    ...deps,
    process: runProcess,
    running,
    stopped,
    source: githubSource({ fetch: github, token }),
    changes: githubChangeOpener({ fetch: github, token, directory: offlineDirectory() }),
    show: gitShow,
    findings: fileFindings,
    isolate: withoutCredentials,
    checkout: reviewClone,
  };
  const awakeRun = keepingAwake(handleRun, log);
  connectHost(
    config.server,
    token,
    { machine, harnesses, ...(runs.length > 0 && { runs, roles: true as const }) },
    {
      onRegistered: (id) => log(`registered as ${id}: ${machine} (${harnesses.join(", ")}) for ${login}`),
      onStart: (message) => void handleStart(message, deps).then(log),
      onRun: (message, report, confirm) => {
        log(`running the ${message.role.kind} for ${message.task} (${message.id})`);
        void awakeRun(message, { ...runDeps, report, confirm }).then((status) => {
          log(runLine(message.id, status));
          report(status);
        });
      },
      onStop: (message) => stopRun(message.id, running, stopped),
      onClosed: (reason) => log(`disconnected (${reason}); retrying in 5s`),
    },
    { seen: new SeenRuns(seenFile()), open: openRuns() },
  );
}
