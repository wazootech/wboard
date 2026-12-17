import { assignIfFree, holdInput, type HoldOptions, presenceFor } from "@/commands/claim.ts";
import type { PresenceClient } from "@/presence/client.ts";
import type { PresenceInput, PresenceRecord } from "@/presence/types.ts";
import { resolveShim } from "@/runner/shim.ts";

/** RENEW_MS is how often `wboard run` renews its hold: well inside the ten-minute lease. */
export const RENEW_MS = 2 * 60_000;

/** NOT_FOUND is the exit code when the command cannot be started, as in a shell. */
export const NOT_FOUND = 127;

/** Child is a started command: its exit code, and a way to pass it a signal. */
export interface Child {
  exited: Promise<number>;
  kill(signal: NodeJS.Signals): void;
}

/** RunDeps is what holding a task for a command needs, so tests can stand in for the server, the child and time. */
export interface RunDeps {
  client: Pick<PresenceClient, "put" | "release">;
  /** spawn starts the command with this terminal's stdin, stdout and stderr. It throws when it cannot start it. */
  spawn: (argv: string[]) => Child;
  /** every calls `tick` every `ms` and returns a function that stops it. */
  every: (ms: number, tick: () => void) => () => void;
  /** onSignal calls `handler` on SIGTERM and SIGHUP, and returns a function that stops listening. */
  onSignal: (handler: (signal: NodeJS.Signals) => void) => () => void;
  warn: (line: string) => void;
  /** claimed runs once the claim is held, before the command starts, such as assigning the issue. */
  claimed?: (record: PresenceRecord) => Promise<void>;
}

/**
 * holdWhile claims a task, runs a command while renewing the claim, and releases it when the command ends, however it
 * ends. It returns the command's exit code. If the claim is refused it throws, and the command never starts.
 */
export async function holdWhile(input: PresenceInput, argv: string[], deps: RunDeps): Promise<number> {
  const record = await deps.client.put(input);
  const failed = (what: string) => (error: unknown) =>
    deps.warn(`could not ${what} ${input.task}: ${error instanceof Error ? error.message : String(error)}`);
  await deps.claimed?.(record).catch(failed("assign"));
  let child: Child;
  try {
    child = deps.spawn(argv);
  } catch (error) {
    failed("start the command for")(error);
    await deps.client.release(input.task).catch(failed("release"));
    return NOT_FOUND;
  }
  const stopRenewing = deps.every(RENEW_MS, () => void deps.client.put(input).catch(failed("renew")));
  // Ctrl-C already reaches the child through the terminal; a SIGTERM or SIGHUP sent to wboard alone is passed on.
  const stopForwarding = deps.onSignal((signal) => child.kill(signal));
  try {
    return await child.exited;
  } finally {
    stopRenewing();
    stopForwarding();
    await deps.client.release(input.task).catch(failed("release"));
  }
}

const SIGNALS: Record<string, number> = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 };

function spawnInherited(argv: string[]): Child {
  const child = Bun.spawn(resolveShim(argv), { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  // A child ended by a signal exits 128 + its number, as in a shell.
  const exited = child.exited.then(() => child.exitCode ?? 128 + (SIGNALS[child.signalCode ?? ""] ?? 0));
  return { exited, kill: (signal) => child.kill(signal) };
}

function onSignal(handler: (signal: NodeJS.Signals) => void): () => void {
  const signals: NodeJS.Signals[] = ["SIGTERM", "SIGHUP"];
  // Listening for SIGINT keeps wboard alive after Ctrl-C until the child, which got it too, has exited.
  const ignore = () => {};
  process.on("SIGINT", ignore);
  for (const signal of signals) process.on(signal, handler);
  return () => {
    process.off("SIGINT", ignore);
    for (const signal of signals) process.off(signal, handler);
  };
}

/** run is `wboard run <task> -- <command>`: it holds the task in the coding activity for as long as the command runs. */
export async function run(task: string, argv: string[], options: HoldOptions & { assign: boolean }): Promise<number> {
  const { client, token } = presenceFor(options.config);
  const input = holdInput(task, options, "coding");
  const warn = (line: string) => void process.stderr.write(`wboard: ${line}\n`);
  const every = (ms: number, tick: () => void) => {
    const timer = setInterval(tick, ms);
    return () => clearInterval(timer);
  };
  const claimed = async (record: PresenceRecord) => {
    const warning = options.assign ? await assignIfFree(token, record.task, record.login) : undefined;
    if (warning) warn(warning);
  };
  return holdWhile(input, argv, { client, spawn: spawnInherited, every, onSignal, warn, claimed });
}
