import { redact } from "@/agent/reason.ts";
import { DISK_FULL, GIT_MISSING, NO_PROGRAM, NOT_STARTED } from "@/core/scm/host-failures.ts";
import { ProgramNotFound } from "@/core/proc/spawn.ts";
import { isOurs } from "@/core/scm/transient.ts";
import { PlanError } from "@/host/plan.ts";
import { loggable } from "@/host/stderr.ts";

/** failureSaid logs why a run failed, and returns what the server is told of it, in wboard's words. */
export function failureSaid(id: string, error: unknown, log: (line: string) => void): string {
  const detail = error instanceof Error ? error.message : String(error);
  log(`${id} failed: ${loggable(redact(detail))}`);
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ENOSPC" || /no space left on device|not enough space on the disk/i.test(detail)) return DISK_FULL;
  // wboard's own git step, which found no git: not any output that merely says so.
  if (/(made|worktree|request): git: command not found$/.test(detail)) return GIT_MISSING;
  if (error instanceof PlanError) return error.said;
  if (error instanceof ProgramNotFound) return NO_PROGRAM;
  return isOurs(error) ? error.message : NOT_STARTED;
}
