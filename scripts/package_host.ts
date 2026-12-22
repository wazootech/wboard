/** Starts `wboard serve` and `wboard host` from an installed package, and checks that a start runs a fake harness. */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { checkCommands } from "./package_commands.ts";

/** Launcher builds the command line for one `wboard` run, and the environment it needs. */
export interface Launcher {
  command: (args: string[]) => string[];
  env: Record<string, string>;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (typeof address !== "object" || address === null) throw new Error("no free port");
  return address.port;
}

/** Output collects a child's output and lets a caller wait for a line of it. */
export function watchOutput(child: ChildProcess): {
  text: () => string;
  until: (pattern: RegExp) => Promise<RegExpExecArray>;
} {
  let text = "";
  child.stdout?.on("data", (chunk) => (text += String(chunk)));
  child.stderr?.on("data", (chunk) => (text += String(chunk)));
  const until = async (pattern: RegExp) => {
    for (let waited = 0; waited < 20_000; waited += 100) {
      const found = pattern.exec(text);
      if (found) return found;
      await wait(100);
    }
    throw new Error(`timed out waiting for ${pattern}; output so far:\n${text}`);
  };
  return { text: () => text, until };
}

/**
 * start runs one `wboard` command in `cwd`, with its own home folder there and none of this computer's wboard
 * settings, so a check reads and writes nothing of the person who runs it.
 */
export function start(
  launcher: Launcher,
  args: string[],
  cwd: string,
  extra: Record<string, string> = {},
): ChildProcess {
  const [program, ...rest] = launcher.command(args);
  const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("WBOARD_")));
  const env = { ...own, HOME: cwd, USERPROFILE: cwd, ...launcher.env, ...extra };
  return spawn(program ?? "", rest, { cwd, env, stdio: "pipe", shell: false });
}

async function writeConfig(dir: string, port: number, marker: string): Promise<string> {
  const root = join(dir, "host-root");
  await mkdir(join(root, "repos", "app", ".git"), { recursive: true });
  await mkdir(join(root, "worktrees", "app", "wboard-1"), { recursive: true });
  const harness = [process.execPath, "-e", "require('node:fs').writeFileSync(process.argv[1], 'ran')", marker];
  const config = join(dir, "wboard.yml");
  // JSON strings are YAML strings, which keeps Windows paths intact.
  const lines = [
    "org: acme",
    `server: http://127.0.0.1:${port}`,
    "sources:",
    "  - search: org:acme is:issue",
    "host:",
    `  root: ${JSON.stringify(root)}`,
    "  harnesses:",
    `    fake: ${JSON.stringify(harness)}`,
  ];
  await writeFile(config, lines.join("\n"));
  return config;
}

/** checkHost serves a presence server, lists the board, registers a host, starts a session, and waits for the harness. */
export async function checkHost(launcher: Launcher, dir: string): Promise<void> {
  const port = await freePort();
  const marker = join(dir, "harness-ran");
  const config = await writeConfig(dir, port, marker);
  const children: ChildProcess[] = [];
  try {
    const serve = start(launcher, ["serve", "--org", "acme", "--host", "127.0.0.1", "--port", String(port)], dir);
    children.push(serve);
    await watchOutput(serve).until(/wboard serve: /);
    const ls = start(launcher, ["ls", "--config", config], dir);
    const out = watchOutput(ls);
    const timer = setTimeout(() => ls.kill(), 20_000);
    const code = await new Promise((resolve) => ls.on("close", resolve)).finally(() => clearTimeout(timer));
    if (code !== 0 || !out.text().includes("app#1")) throw new Error(`wboard ls exited ${code}:\n${out.text()}`);
    console.log("ok: wboard ls against a stub");
    await checkCommands({ launcher, dir, config, server: `http://127.0.0.1:${port}` });
    const host = start(launcher, ["host", "--config", config], dir);
    children.push(host);
    const [, id] = await watchOutput(host).until(/registered as (\S+):/);
    const response = await fetch(`http://127.0.0.1:${port}/v1/start`, {
      method: "POST",
      headers: { authorization: "bearer stub-token", "content-type": "application/json" },
      body: JSON.stringify({ runner: id, task: "acme/app#1", harness: "fake" }),
    });
    if (!response.ok) throw new Error(`starting a session got HTTP ${response.status}`);
    for (let waited = 0; !existsSync(marker); waited += 100) {
      if (waited > 20_000) throw new Error("the host never ran the fake harness");
      await wait(100);
    }
    console.log("ok: wboard host took a start and ran the fake harness");
  } finally {
    for (const child of children) child.kill();
  }
}
