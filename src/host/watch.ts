import type { AgentAdapter } from "@/agent/contract.ts";
import { redact } from "@/agent/reason.ts";
import type { Running, RunResult } from "@/host/headless.ts";
import { loggable } from "@/host/stderr.ts";

/**
 * Watching a run's output as it arrives, for an adapter that can say how far it got (#399). It ends a program that
 * never begins working, or that stays alive after its final event. An adapter without `progress` is never watched.
 */

/** WatchLimits is how long a watched run may take, and how often its output is looked at. */
export interface WatchLimits {
  /** startMs is how long a run may go without showing work. */
  startMs: number;
  /** graceMs is how long a program may stay alive, and silent, after its final event. */
  graceMs: number;
  /** retryMs is how long a program may outlive a kill before the next one. */
  retryMs: number;
  lookMs: number;
}

/** WATCH_LIMITS are a host's limits. The start limit is long, so that a slow model is not ended. */
export const WATCH_LIMITS: WatchLimits = { startMs: 10 * 60_000, graceMs: 30_000, retryMs: 5000, lookMs: 1000 };

/** Watched is a run being watched. */
export interface Watched {
  running: Running;
  /** stopped is true once a Stop ended the run. */
  stopped(): boolean;
  /**
   * settle gives what to read of the ended run, or nothing for one wboard ended before it showed any work. When the
   * whole output of a run wboard ended still ends in its final event, the exit code is wboard's doing, so it reads as
   * 0; the output still says whether the run failed.
   */
  settle(result: RunResult): RunResult | undefined;
}

/** watchRun watches a run for as long as it is alive. */
export function watchRun(
  running: Running,
  adapter: Pick<AgentAdapter, "progress">,
  log: (line: string) => void,
  limits: WatchLimits = WATCH_LIMITS,
  now: () => number = Date.now,
): Watched {
  const { progress } = adapter;
  const { output } = running;
  if (!progress || !output) return { running, stopped: () => false, settle: (result) => result };
  let broken = false;
  const ask = (text: string) => {
    if (broken) return undefined;
    try {
      return progress(text);
    } catch (error) {
      broken = true;
      log(`reading the program's progress failed (${(error as Error).name}), so this run is no longer watched`);
      return undefined;
    }
  };
  let last = now();
  let read = 0;
  let started = false;
  let finished = false;
  // Time awake, added up look by look: without a start, silent after the end, and since the last kill.
  let waited = 0;
  let quiet = 0;
  let outlived = 0;
  let kills = 0;
  let stopped = false;
  let ending: "finished" | "not started" | undefined;
  const kill = () => {
    outlived = 0;
    // Asked twice, then forced.
    running.kill(++kills > 2);
  };
  const end = (why: "finished" | "not started") => {
    ending = why;
    log(
      why === "finished"
        ? "the program was still running after its final event, so wboard ended it"
        : "the program showed no work in time, so wboard ended it",
    );
    kill();
  };
  const look = () => {
    // A long gap is the host asleep, or too busy to look, and is not the program's time.
    const at = now();
    const step = Math.min(Math.max(at - last, 0), 2 * limits.lookMs);
    last = at;
    // A program that has exited is left alone: its last output is still being read, and its ID may be reused.
    if (running.exited?.()) return;
    if (kills > 0) {
      outlived += step;
      if (outlived >= limits.retryMs) kill();
      return;
    }
    const text = output();
    if (text.length !== read) {
      read = text.length;
      const state = ask(text);
      started ||= state !== undefined;
      finished = state === "finished";
      quiet = 0;
    }
    if (broken) return;
    if (finished) {
      quiet += step;
      if (quiet >= limits.graceMs) end("finished");
    } else if (!started) {
      waited += step;
      if (waited >= limits.startMs) end("not started");
    }
  };
  const timer = setInterval(look, limits.lookMs);
  return {
    running: {
      done: running.done.finally(() => clearInterval(timer)),
      output,
      exited: () => running.exited?.() ?? false,
      kill: (force) => running.kill(force),
      stop: () => {
        // A run wboard is already ending as finished keeps its report; the Stop is only another try.
        stopped ||= ending !== "finished";
        kill();
      },
    },
    stopped: () => stopped,
    settle: (result) => {
      if (!ending) return result;
      // Asked of the whole output: more may have arrived while the program was being ended.
      if (ask(result.stdout) === "finished") {
        const { signal: _, ...rest } = result;
        return { ...rest, code: 0 };
      }
      if (ending === "finished") return result;
      log(`stderr: ${loggable(redact(result.stderr.trim())) || "none"}`);
      return undefined;
    },
  };
}
