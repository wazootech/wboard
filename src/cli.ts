#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { HELP } from "@/cli/help.ts";
import { ConfigError } from "@/config/parse.ts";
import { GitHubError } from "@/github/client.ts";
import { PresenceError } from "@/presence/client.ts";

const OPTIONS = {
  config: { type: "string" },
  json: { type: "boolean", default: false },
  done: { type: "boolean", default: false },
  port: { type: "string" },
  host: { type: "string", default: "127.0.0.1" },
  org: { type: "string" },
  note: { type: "string" },
  phase: { type: "string" },
  harness: { type: "string" },
  agent: { type: "string" },
  session: { type: "string" },
  url: { type: "string" },
  "no-assign": { type: "boolean", default: false },
  clear: { type: "boolean", default: false },
  limit: { type: "string", default: "5" },
  watch: { type: "boolean", default: false },
  interval: { type: "string", default: "60" },
  help: { type: "boolean", short: "h", default: false },
} as const;

type Values = ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>["values"];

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
  if (!task) throw new ConfigError("name a task: owner/repo#123");
  return task;
}

/** run dispatches one command. It returns an exit code, or -1 for a command that keeps running. */
async function run(command: string, task: string | undefined, values: Values): Promise<number> {
  const config = values.config;
  const { note, phase, harness, agent, url } = values;
  const hold = { config, note, phase, harness, agent, url };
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
    (await import("@/commands/web.ts")).web({ config, port: port(values.port, 4800) });
    return -1;
  } else if (command === "serve") {
    (await import("@/commands/serve.ts")).serveCommand({
      config,
      org: values.org,
      host: values.host,
      port: port(values.port, 4900),
    });
    return -1;
  } else if (command === "claim") {
    const assign = !values["no-assign"];
    await (await import("@/commands/claim.ts")).claim(needTask(task), { ...hold, session: values.session, assign });
  } else if (command === "attach") {
    const flags = { ...hold, session: values.session, assign: !values["no-assign"], clear: values.clear };
    await (await import("@/commands/attach.ts")).attach(task, flags);
  } else if (command === "update") {
    await (await import("@/commands/claim.ts")).update(needTask(task), { ...hold, session: values.session });
  } else if (command === "release") {
    await (await import("@/commands/claim.ts")).release(needTask(task), { config });
  } else if (command === "next") {
    const limit = Number(values.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new ConfigError("--limit must be from 1 to 50");
    return (await import("@/commands/next.ts")).next({ config, json: values.json, limit });
  } else if (command === "runner") {
    await (await import("@/commands/runner.ts")).runner({ config });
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
  const { values, positionals } = parseArgs({ args: process.argv.slice(2), allowPositionals: true, options: OPTIONS });
  const [command, task] = positionals;
  if (values.help || !command) {
    process.stdout.write(HELP);
    process.exitCode = values.help ? 0 : 2;
  } else {
    const code = await run(command, task, values);
    if (code >= 0) process.exitCode = code;
  }
} catch (error) {
  const known = [ConfigError, GitHubError, PresenceError, TypeError].some((kind) => error instanceof kind);
  if (!known || !(error instanceof Error)) throw error;
  process.stderr.write(`wboard: ${error.message}\n`);
  process.exitCode = 1;
}
