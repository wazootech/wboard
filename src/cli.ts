#!/usr/bin/env node
import { HELP } from "@/cli/help.ts";
import { checkOptions, parseCommandLine, UsageError, type Values } from "@/cli/options.ts";
import { eachTask, taskArgs } from "@/cli/tasks.ts";
import { ConfigError } from "@/config/parse.ts";
import { GitHubError } from "@/github/client.ts";
import { PresenceError } from "@/presence/client.ts";

function port(text: string | undefined, fallback: number): number {
  const value = Number(text ?? fallback);
  if (!Number.isInteger(value) || value < 0 || value > 65535) throw new ConfigError("--port must be a port number");
  return value;
}

function interval(text: string): number {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 10 || value > 3600) throw new ConfigError("--interval must be 10 to 3600");
  return value;
}

function needTask(task: string | undefined): string {
  if (!task) throw new ConfigError("name a work item: owner/repo#123");
  return task;
}

/** run dispatches one command. It returns an exit code, or -1 for a command that keeps running. */
async function run(command: string, args: string[], values: Values, rest?: string[]): Promise<number> {
  const [task] = args;
  const config = values.config;
  const { note, harness, agent, url } = values;
  if (values.phase !== undefined)
    process.stderr.write("wboard: --phase is now --activity; --phase still works for one release\n");
  if (values.activity !== undefined && values.phase !== undefined && values.activity !== values.phase)
    throw new UsageError("give --activity or --phase, not both");
  const activity = values.activity ?? values.phase;
  const hold = { config, note, activity, harness, agent, url };
  if (command === "ls" && values.watch) {
    if (values.json) throw new ConfigError("--watch does not take --json");
    (await import("@/commands/ls-watch.ts")).lsWatch({
      config,
      done: values.done,
      interval: interval(values.interval),
    });
    return -1;
  } else if (command === "ls") {
    return (await import("@/commands/ls.ts")).ls({ config, json: values.json, done: values.done });
  } else if (command === "watch") {
    (await import("@/commands/watch.ts")).watch({ config, json: values.json });
    return -1;
  } else if (command === "web") {
    await (await import("@/commands/web.ts")).web({ config, port: port(values.port, 4800) });
    return -1;
  } else if (command === "serve") {
    await (
      await import("@/commands/serve.ts")
    ).serveCommand({
      config,
      org: values.org,
      host: values.host,
      port: port(values.port, 4900),
    });
    return -1;
  } else if (command === "claim" || command === "update" || command === "release") {
    const { claim, update, release } = await import("@/commands/claim.ts");
    const flags = { ...hold, session: values.session };
    const assign = !values["no-assign"];
    const act = { claim: (id: string) => claim(id, { ...flags, assign }), update: (id: string) => update(id, flags) };
    return eachTask(
      await taskArgs(args),
      command === "release" ? (id) => release(id, { config, session: values.session }) : act[command],
    );
  } else if (command === "attach") {
    const flags = { ...hold, session: values.session, assign: !values["no-assign"], clear: values.clear };
    await (await import("@/commands/attach.ts")).attach(task, flags);
  } else if (command === "run") {
    if (!rest?.length)
      throw new UsageError("wboard run: give the command after --, as in: wboard run owner/repo#1 -- claude");
    const flags = { ...hold, session: values.session, assign: !values["no-assign"] };
    return (await import("@/commands/run.ts")).run(needTask(task), rest, flags);
  } else if (command === "next") {
    const limit = Number(values.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new ConfigError("--limit must be from 1 to 50");
    return (await import("@/commands/next.ts")).next({ config, json: values.json, limit });
  } else if (command === "log") {
    const { exportLog, verifyLog } = await import("@/commands/log.ts");
    if (task === "verify") return verifyLog(args[1]);
    if (task !== "export") throw new UsageError("wboard log: use export or verify FILE");
    return exportLog({ config, after: values.after, count: values.count, out: values.out });
  } else if (command === "host" || command === "runner") {
    await (await import("@/commands/host.ts")).host({ config, alias: command === "runner" });
    return -1;
  } else if (command === "mcp") {
    await (await import("@/commands/mcp.ts")).mcp({ config });
  } else if (command === "hook") {
    // Codex notify passes its JSON as the last argument; Claude Code sends it on stdin.
    await (await import("@/commands/hook.ts")).hook({ config, payload: task });
  } else {
    process.stderr.write(`wboard: unknown command "${command}"\n\n${HELP}`);
    return 2;
  }
  return 0;
}

try {
  const { values, positionals, given, rest } = parseCommandLine(process.argv.slice(2));
  const [command, ...args] = positionals;
  if (values.help) {
    process.stdout.write(HELP);
  } else if (!command) {
    process.stderr.write(HELP);
    process.exitCode = 2;
  } else {
    checkOptions(command, given);
    if (rest && command !== "run") throw new UsageError(`wboard ${command}: -- is only for wboard run`);
    const code = await run(command, args, values, rest);
    if (code >= 0) process.exitCode = code;
  }
} catch (error) {
  if (error instanceof UsageError) {
    process.stderr.write(`${error.message.startsWith("wboard") ? "" : "wboard: "}${error.message}\n`);
    process.exitCode = 2;
  } else {
    const known = [ConfigError, GitHubError, PresenceError, TypeError].some((kind) => error instanceof kind);
    if (!known || !(error instanceof Error)) throw error;
    process.stderr.write(`wboard: ${error.message}\n`);
    process.exitCode = 1;
  }
}
