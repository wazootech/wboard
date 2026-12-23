import type { Usage } from "@/backend/contract.ts";
import { childEnv } from "@/host/launch.ts";
import { releaseOutput } from "@/host/output.ts";
import { stderrTail } from "@/host/stderr.ts";
import { exitStatus, runSync, start } from "@/core/proc/spawn.ts";

/** RunResult is what a headless run left: its exit status, stdout, and bounded stderr. */
export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  signal?: string;
  /** heldOpen is true when output was still open after the program exited, so a process it started may live on. */
  heldOpen?: boolean;
}

/** Running is one headless run in progress: its exit status and output once it ends, and a way to end it early. */
export interface Running {
  done: Promise<RunResult>;
  kill(): void;
  /** exited is true once the program has ended, while its last output may still be read. */
  exited?(): boolean;
}

/**
 * RunProcess starts a program with an argument array, in a folder, with extra environment, and captures stdout and
 * the last lines of stderr. With `input`, it writes it to the program's stdin and closes it, as a prompt too long for
 * a command line goes.
 */
export type RunProcess = (argv: string[], cwd: string, env: Record<string, string>, input?: string) => Running;

/** killTree ends a run and, on Windows, every process it started, which killing the top process alone leaves running. */
function killTree(pid: number | undefined, kill: () => void): void {
  if (process.platform !== "win32" || pid === undefined) return kill();
  if (runSync(["taskkill", "/T", "/F", "/PID", String(pid)]).code !== 0) kill();
}

/** runProcess is the real RunProcess. Like a plain start, it never goes through a shell. */
export const runProcess: RunProcess = (argv, cwd, env, input) => {
  const child = start(argv, {
    cwd,
    env: childEnv(process.env, env),
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => (stderr = stderrTail(stderr + chunk)));
  const held = releaseOutput(child);
  child.stdin?.on("error", () => {}); // EPIPE: the program ended before reading its input.
  child.stdin?.end(input);
  const done = exitStatus(child).then(({ code, signal }) => {
    return { code, stdout, stderr, ...(signal && { signal }), ...(held() && { heldOpen: true }) };
  });
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  return { done, exited, kill: () => killTree(child.pid, () => void child.kill()) };
};

/** ARGV_MAX is the most characters a role run's command line may hold; Windows refuses one past 32,767. */
export const ARGV_MAX = 30_000;

/** HEARTBEAT_MS is how often a host says a run still lives, so a brief disconnect never reads as 30 minutes silent. */
export const HEARTBEAT_MS = 5 * 60_000;

/** RunOutput is what a headless run printed: its final message, and, from Claude Code's JSON, counts and list cost. */
export interface RunOutput {
  text: string;
  /** failed is true when the harness said the run ended in an error. */
  failed?: boolean;
  usage?: Usage;
  /** listCents is what the run would cost at API list price. The person's subscription pays, so it is only logged. */
  listCents?: number;
}

type Fields = Record<string, unknown>;
const count = (value: unknown): number =>
  Number.isFinite(value) && (value as number) > 0 ? Math.round(value as number) : 0;

/** resultObject finds the result object in Claude Code's `--output-format json`: one object, or a list ending in one. */
export function resultObject(stdout: string): Record<string, unknown> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(stdout.trim());
  } catch {
    return undefined;
  }
  const last: unknown = Array.isArray(value) ? value.findLast((item) => (item as Fields)?.type === "result") : value;
  const result = (last ?? {}) as Fields;
  return result.type === "result" ? result : undefined;
}

/**
 * readOutput reads a headless run's stdout. Claude Code's `--output-format json` gives the final message as
 * `result`, token counts as `usage`, and a list price as `total_cost_usd`; any other output is the final message.
 * Usage records cents as zero: no API money is spent on a person's subscription (#256).
 */
export function readOutput(stdout: string): RunOutput {
  const result = resultObject(stdout);
  if (typeof result?.result !== "string") return { text: stdout };
  const u = (result.usage ?? {}) as Fields;
  const usage: Usage = {
    inputTokens: count(u.input_tokens),
    outputTokens: count(u.output_tokens),
    cacheReadTokens: count(u.cache_read_input_tokens),
    cacheWriteTokens: count(u.cache_creation_input_tokens),
    activeSeconds: count(Number(result.duration_ms) / 1000),
    cents: 0,
  };
  const cost = Number(result.total_cost_usd);
  const listCents = Number.isFinite(cost) && cost >= 0 ? Math.round(cost * 100) : undefined;
  return {
    text: result.result,
    usage,
    ...(result.is_error === true && { failed: true }),
    ...(listCents !== undefined && { listCents }),
  };
}
