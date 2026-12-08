#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { ConfigError } from "@/config/parse.ts";
import { GitHubError } from "@/github/client.ts";

const HELP = `wboard: who is working on which GitHub task

Usage:
  wboard ls [--json] [--done]   print the board once
  wboard web [--port N]         serve the board at http://127.0.0.1:4800, or the next free port

Options:
  --config PATH   the config file (default: ./wboard.yml, then ~/.config/wboard/wboard.yml)
  -h, --help      show this help

The GitHub token comes from GITHUB_TOKEN, GH_TOKEN, or \`gh auth token\`.
`;

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: "string" },
      json: { type: "boolean", default: false },
      done: { type: "boolean", default: false },
      port: { type: "string", default: "4800" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [command] = positionals;
  if (values.help || !command) {
    process.stdout.write(HELP);
    return values.help ? 0 : 2;
  }
  if (command === "ls") {
    const { ls } = await import("@/commands/ls.ts");
    await ls({ config: values.config, json: values.json, done: values.done });
    return 0;
  }
  if (command === "web") {
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ConfigError("--port must be a port number");
    const { web } = await import("@/commands/web.ts");
    web({ config: values.config, port });
    return -1;
  }
  process.stderr.write(`wboard: unknown command "${command}"\n\n${HELP}`);
  return 2;
}

try {
  const code = await main(process.argv.slice(2));
  if (code >= 0) process.exitCode = code;
} catch (error) {
  if (error instanceof ConfigError || error instanceof GitHubError || error instanceof TypeError) {
    process.stderr.write(`wboard: ${error.message}\n`);
    process.exitCode = 1;
  } else throw error;
}
