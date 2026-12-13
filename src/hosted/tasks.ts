import type { Config } from "@/config/types.ts";
import type { Snapshot } from "@/core/task-cache.ts";
import type { PresenceStub } from "@/worker/route.ts";

/** requestTasks asks a person's BoardObject for their tasks, as a stream of JSON lines. */
export function requestTasks(board: PresenceStub, token: string, config: Config): Promise<Response> {
  const init = { method: "POST", headers: { authorization: `bearer ${token}` }, body: JSON.stringify({ config }) };
  return board.fetch(new Request("https://board.internal/tasks", init));
}

/** lastSnapshot reads a BoardObject's stream to its done snapshot, throwing on an error line. */
export async function lastSnapshot(response: Response): Promise<Snapshot> {
  const lines = (await response.text()).split("\n").filter(Boolean);
  const last = JSON.parse(lines.at(-1) ?? "{}") as Partial<Snapshot> & { error?: string };
  if (last.error || !response.ok) throw new Error(last.error ?? `board cache answered ${response.status}`);
  if (!last.done || !last.tasks) throw new Error("board cache stream ended early");
  return last as Snapshot;
}
