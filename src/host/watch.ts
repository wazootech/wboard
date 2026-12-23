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
  lookMs: number;
}

/** WATCH_LIMITS are a host's limits. The start limit is long, so that a slow model is not ended. */
export const WATCH_LIMITS: WatchLimits = { startMs: 10 * 60_000, graceMs: 30_000, lookMs: 1000 };

/** Watched is a run being watched. */
export interface Watched {
  running: Running;
  /**
   * settle gives what to read of the ended run, or nothing for one wboard ended before it showed any work. After a
   * finished run that wboard ended, the exit code is wboard's doing, so it reads as 0; the output still says whether
   * the run failed.
   */
  settle(result: RunResult): RunResult | undefined;
}

/** watchRun watches a run for as long as it is alive. */
export function watchRun(
  running: Running,
  adapter: Pick<AgentAdapter, "progress">,
  log: (line: string) => void,
  limits: WatchLimits = WATCH_LIMITS,
): Watched {
  const { progress } = adapter;
  const { output } = running;
  if (!progress || !output) return { running, settle: (result) => result };
  const began = Date.now();
  let read = 0;
  let started = false;
  let finishedAt: number | undefined;
  let ending: "finished" | "not started" | undefined;
  const end = (why: "finished" | "not started") => {
    clearInterval(timer);
    ending = why;
    log(
      why === "finished"
        ? "the program was still running after its final event, so wboard ended it"
        : "the program showed no work in time, so wboard ended it",
    );
    running.kill();
  };
  const look = () => {
    // A program that has exited is left alone: its last output is still being read, and its ID may be reused.
    if (running.exited?.()) return;
    const text = output();
    // Read again only when more has arrived, at most once a look.
    if (text.length !== read) {
      read = text.length;
      const state = progress(text);
      started ||= state !== undefined;
      finishedAt = state === "finished" ? Date.now() : undefined;
    }
    if (finishedAt !== undefined) {
      if (Date.now() - finishedAt >= limits.graceMs) end("finished");
    } else if (!started && Date.now() - began >= limits.startMs) end("not started");
  };
  const timer = setInterval(look, limits.lookMs);
  return {
    running: {
      done: running.done.finally(() => clearInterval(timer)),
      output,
      // A run wboard ended as finished keeps its report when a Stop arrives before the process is gone.
      exited: () => ending === "finished" || (running.exited?.() ?? false),
      // Someone else is ending the run, such as a Stop, so it is no longer watched.
      kill: () => {
        clearInterval(timer);
        running.kill();
      },
    },
    settle: (result) => {
      if (!ending) return result;
      // The final event may have arrived while a run that looked stuck was being ended.
      if (ending === "finished" || progress(result.stdout) === "finished") {
        const { signal: _, ...rest } = result;
        return { ...rest, code: 0 };
      }
      log(`stderr: ${loggable(redact(result.stderr.trim())) || "none"}`);
      return undefined;
    },
  };
}
