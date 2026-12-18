import type { RunRole, StartSpec } from "@/backend/contract.ts";
import type { SessionRecord } from "@/core/session.ts";

/**
 * placedAfter is the part of a start spec that ties a run to the run it follows (#256): the same task, its role, and
 * the meta of that run, so a backend that places runs on machines starts it where that run ran.
 */
export const placedAfter = (run: SessionRecord, role: RunRole): Pick<StartSpec, "task" | "role" | "placedWith"> => ({
  task: run.task,
  role,
  ...(run.meta && { placedWith: run.meta }),
});
