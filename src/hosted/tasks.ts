import { Said } from "@/core/scm/transient.ts";
import type { Config } from "@/config/types.ts";
import type { Snapshot } from "@/core/task-cache.ts";
import { readLines } from "@/web/ndjson.ts";
import type { PresenceStub } from "@/worker/route.ts";

/** requestTasks asks a person's BoardObject for their tasks, as a stream of JSON lines. */
export function requestTasks(board: PresenceStub, token: string, config: Config): Promise<Response> {
  const init = { method: "POST", headers: { authorization: `bearer ${token}` }, body: JSON.stringify({ config }) };
  return board.fetch(new Request("https://board.internal/tasks", init));
}

/** readSnapshots calls `onSnapshot` with each snapshot as it arrives, and throws unless the stream ends with a done one. */
export async function readSnapshots(response: Response, onSnapshot: (snapshot: Snapshot) => void): Promise<void> {
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Said(body.error ?? `board cache answered ${response.status}`);
  }
  let done = false;
  await readLines(response, (value) => {
    const snapshot = value as Snapshot;
    done = snapshot.done;
    onSnapshot(snapshot);
  });
  if (!done) throw new Said("board cache stream ended early");
}

/** lastSnapshot reads a BoardObject's stream to its done snapshot. */
export async function lastSnapshot(response: Response): Promise<Snapshot> {
  let last: Snapshot | undefined;
  await readSnapshots(response, (snapshot) => (last = snapshot));
  return last as Snapshot;
}
