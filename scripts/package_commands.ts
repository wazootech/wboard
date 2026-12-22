/** Runs the installed `mcp`, `web`, `hook`, `claim`, and `ls` without `--config`, against the check's servers. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Launcher, start, watchOutput } from "./package_host.ts";

/** Checked is the running package check: how to start `wboard`, its folder, its config and its presence server. */
export interface Checked {
  launcher: Launcher;
  dir: string;
  config: string;
  server: string;
}

/** finish runs one command to its end, within 30 seconds, and gives its output. */
async function finish(it: Checked, args: string[], input = "", env: Record<string, string> = {}) {
  const child = start(it.launcher, args, it.dir, env);
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => (stdout += String(chunk)));
  child.stderr?.on("data", (chunk) => (stderr += String(chunk)));
  child.stdin?.end(input);
  const timer = setTimeout(() => child.kill(), 30_000);
  const code = await new Promise((resolve) => child.on("close", resolve)).finally(() => clearTimeout(timer));
  if (code !== 0) throw new Error(`wboard ${args[0]} exited ${code}:\n${stdout}${stderr}`);
  return { stdout, stderr };
}

function expectText(command: string, text: string, part: string): void {
  if (!text.includes(part)) throw new Error(`wboard ${command} did not print ${part}:\n${text}`);
}

/** held fails unless the presence server says the work item is held. */
async function held(it: Checked, command: string, task: string): Promise<void> {
  const response = await fetch(`${it.server}/v1/presence`, { headers: { authorization: "bearer stub-token" } });
  expectText(command, await response.text(), task);
}

/** An initialize, a tools/list and a claim, then the end of input: only protocol on stdout, one answer each. */
async function checkMcp(it: Checked): Promise<void> {
  const client = { name: "check \u2028 é" };
  const messages = [
    { id: 1, method: "initialize", params: { clientInfo: client } },
    { method: "notifications/initialized" },
    { id: 2, method: "tools/list" },
    { id: 3, method: "tools/call", params: { name: "wboard_claim", arguments: { task: "acme/app#4" } } },
  ];
  const input = messages.map((message) => `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`).join("");
  const { stdout } = await finish(it, ["mcp", "--config", it.config], input);
  const answers = stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { id: number; result?: { isError?: boolean } });
  if (answers.map((a) => a.id).join() !== "1,2,3") throw new Error(`wboard mcp answered:\n${stdout}`);
  const installed = join(it.dir, "node_modules", "@wazootech", "wboard", "package.json");
  const { version } = JSON.parse(await readFile(installed, "utf8")) as { version: string };
  expectText("mcp", stdout, `"serverInfo":{"name":"wboard","version":"${version}"}`);
  expectText("mcp", stdout, "wboard_claim");
  if (answers[2]?.result?.isError !== false && answers[2]?.result?.isError !== undefined) {
    throw new Error(`wboard mcp could not claim:\n${stdout}`);
  }
  expectText("mcp", stdout, "claimed acme/app#4");
  console.log("ok: wboard mcp initialized, listed its tools and claimed");
}

async function checkWeb(it: Checked): Promise<void> {
  const web = start(it.launcher, ["web", "--config", it.config, "--port", "0"], it.dir);
  try {
    const [, url] = await watchOutput(web).until(/wboard web: (http:\S+)/);
    const response = await fetch(`${url}/api/board`, { signal: AbortSignal.timeout(20_000) });
    const board = await response.text();
    if (!response.ok) throw new Error(`wboard web answered HTTP ${response.status}: ${board}`);
    expectText("web", board, "app#1");
    console.log("ok: wboard web served the board");
  } finally {
    web.kill();
  }
}

/** checkCommands runs each of them once. */
export async function checkCommands(it: Checked): Promise<void> {
  // Without --config, so the home folder is read as a user's run reads it.
  expectText("ls", (await finish(it, ["ls"])).stdout, "app#1");
  console.log("ok: wboard ls without --config");
  await checkMcp(it);
  await checkWeb(it);
  const payload = JSON.stringify({ hook_event_name: "SessionStart", session_id: "check" });
  await finish(it, ["hook", "--config", it.config], payload, { WBOARD_TASK: "acme/app#2" });
  await held(it, "hook", "acme/app#2");
  console.log("ok: wboard hook held a work item");
  expectText("claim", (await finish(it, ["claim", "acme/app#3", "--config", it.config])).stdout, "claimed acme/app#3");
  await held(it, "claim", "acme/app#3");
  console.log("ok: wboard claim");
}
