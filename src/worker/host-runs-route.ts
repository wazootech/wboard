import { parseRun, parseStatus, type StopMessage } from "@/presence/run-wire.ts";
import type { HubSocket } from "@/worker/hub.ts";
import type { HostRuns } from "@/worker/host-runs.ts";

/** HOST_RUNS_PATH is where the Worker sends, reads, and stops runs on people's hosts (#256). Never routed from outside. */
export const HOST_RUNS_PATH = "/internal/host-runs/";

/** HostRunsDeps is what the host-run routes need: the org's open sockets and its run store. */
export interface HostRunsDeps {
  sockets: () => HubSocket[];
  runs: HostRuns;
}

const json = (status: number, body: unknown) => Response.json(body, { status });

/** hostSocket finds the newest registered socket of `login`'s host `machine`. */
export function hostSocket(sockets: HubSocket[], login: string, machine: string): HubSocket | undefined {
  return sockets.findLast((socket) => {
    const tag = socket.tag();
    return tag?.kind === "runner" && tag.login === login && tag.runner?.machine === machine;
  });
}

async function send(request: Request, deps: HostRunsDeps): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { login?: unknown; machine?: unknown; run?: unknown } | null;
  const run = parseRun(JSON.stringify(body?.run ?? null));
  const { login, machine } = body ?? {};
  if (!run || typeof login !== "string" || typeof machine !== "string" || run.by !== login)
    return json(400, { error: "send login, machine, and a run by that login" });
  const socket = hostSocket(deps.sockets(), login, machine);
  if (!socket) return json(409, { error: `the host ${machine} is not connected` });
  deps.runs.sent(run.id, login, machine);
  socket.send(JSON.stringify(run));
  return json(202, { sent: run.id });
}

function stop(id: string, deps: HostRunsDeps): Response {
  const entry = deps.runs.entry(id);
  const socket = entry && hostSocket(deps.sockets(), entry.login, entry.machine);
  const message: StopMessage = { type: "stop", id };
  socket?.send(JSON.stringify(message));
  deps.runs.forget(id);
  return new Response(null, { status: 204 });
}

/**
 * handleHostRuns answers `POST send` with `{login, machine, run}` (202, or 409 when that host is not connected),
 * `GET <id>` with the run's status and usage (404 for no such run), and `POST <id>/stop`, which asks the host to end
 * the run and forgets it once it has ended.
 */
export async function handleHostRuns(request: Request, deps: HostRunsDeps): Promise<Response> {
  const rest = new URL(request.url).pathname.slice(HOST_RUNS_PATH.length);
  if (request.method === "POST" && rest === "send") return send(request, deps);
  const [id, action] = rest.split("/").map(decodeURIComponent);
  if (!id) return json(404, { error: "not found" });
  if (request.method === "POST" && action === "stop") return stop(id, deps);
  if (request.method !== "GET" || action !== undefined) return json(404, { error: "not found" });
  const entry = deps.runs.entry(id);
  const connected = entry !== undefined && hostSocket(deps.sockets(), entry.login, entry.machine) !== undefined;
  const reading = deps.runs.read(id, connected);
  return reading ? json(200, reading) : json(404, { error: "no such run" });
}

/**
 * hostSocketMessage takes a status a registered host sent about one of its runs, and says whether the text was a
 * status. A status about a run sent to another login or machine changes nothing.
 */
export function hostSocketMessage(socket: HubSocket, text: string, runs: () => HostRuns): boolean {
  const tag = socket.tag();
  if (tag?.kind !== "runner" || !tag.runner) return false;
  const status = parseStatus(text);
  if (!status) return false;
  if (!runs().report(tag.login, tag.runner.machine, status))
    console.warn("wboard host:", tag.login, tag.runner.machine, "sent a status for a run it was not sent");
  return true;
}
