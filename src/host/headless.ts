import type { Usage } from "@/backend/contract.ts";
import { childEnv } from "@/host/launch.ts";
import { resolveShim } from "@/host/shim.ts";

/** Running is one headless run in progress: its exit code and output once it ends, and a way to end it early. */
export interface Running {
  done: Promise<{ code: number; stdout: string }>;
  kill(): void;
}

/** RunProcess starts a program with an argument array, in a folder, with extra environment, and captures stdout. */
export type RunProcess = (argv: string[], cwd: string, env: Record<string, string>) => Running;

/** runProcess is the real RunProcess. Like a plain start, it never goes through a shell. */
export const runProcess: RunProcess = (argv, cwd, env) => {
  const child = Bun.spawn(resolveShim(argv), {
    cwd,
    env: childEnv(process.env, env),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });
  const done = Promise.all([new Response(child.stdout).text(), child.exited]).then(([stdout, code]) => ({
    code,
    stdout,
  }));
  return { done, kill: () => child.kill() };
};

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

/** claudeResult finds the result object in Claude Code's `--output-format json`: one object, or a list ending in one. */
function claudeResult(stdout: string): Fields | undefined {
  let value: unknown;
  try {
    value = JSON.parse(stdout.trim());
  } catch {
    return undefined;
  }
  const last: unknown = Array.isArray(value) ? value.findLast((item) => (item as Fields)?.type === "result") : value;
  const result = (last ?? {}) as Fields;
  return result.type === "result" && typeof result.result === "string" ? result : undefined;
}

/**
 * readOutput reads a headless run's stdout. Claude Code's `--output-format json` gives the final message as
 * `result`, token counts as `usage`, and a list price as `total_cost_usd`; any other output is the final message.
 * Usage records cents as zero: no API money is spent on a person's subscription (#256).
 */
export function readOutput(stdout: string): RunOutput {
  const result = claudeResult(stdout);
  if (!result) return { text: stdout };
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
    text: String(result.result),
    usage,
    ...(result.is_error === true && { failed: true }),
    ...(listCents !== undefined && { listCents }),
  };
}
