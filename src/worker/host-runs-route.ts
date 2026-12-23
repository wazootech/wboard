import { isPing, parseRun, parseStatus, PONG_TEXT, type StopMessage } from "@/presence/run-wire.ts";
import type { HubSocket } from "@/worker/hub.ts";
import { heardFrom } from "@/worker/host-quiet.ts";
import { NOT_CONNECTED, type HostRuns } from "@/worker/host-runs.ts";
import { hostSocket } from "@/worker/host-socket.ts";

/** HOST_RUNS_PATH is where the Worker sends, reads, and stops runs on people's hosts (#256). Never routed from outside. */
export const HOST_RUNS_PATH = "/internal/host-runs/";

/** HostRunsDeps is what the host-run routes need: the org's open sockets and its run store. */
export interface HostRunsDeps {
  sockets: () => HubSocket[];
  runs: HostRuns;
}

const json = (status: number, body: unknown) => Response.json(body, { status });

async function send(request: Request, deps: HostRunsDeps): Promise<Response> {
  const body = (await request.json().catch(() => null)) as {
    login?: unknown;
    machine?: unknown;
    run?: unknown;
  } | null;
  const run = parseRun(JSON.stringify(body?.run ?? null));
  const { login, machine } = body ?? {};
  if (!run || typeof login !== "string" || typeof machine !== "string" || run.by !== login)
    return json(400, { error: "send login, machine, and a run by that login" });
  const socket = hostSocket(deps.sockets(), login, machine);
  if (!socket) return json(409, { error: `the host ${machine} ${NOT_CONNECTED}` });
  deps.runs.sent(run, machine);
  socket.send(JSON.stringify(run));
  return json(202, { sent: run.id });
}

function stop(id: string, deps: HostRunsDeps): Response {
  const entry = deps.runs.entry(id);
  // Read before `forget`, which keeps the stop of a run not yet over.
  const over = !entry || deps.runs.read(id, true)?.status.state === "ended";
  const socket = entry && hostSocket(deps.sockets(), entry.login, entry.machine);
  const message: StopMessage = { type: "stop", id };
  socket?.send(JSON.stringify(message));
  deps.runs.forget(id);
  // A host not seen awake may be asleep with its socket open: it has not heard the stop (#537).
  if (over || (socket && deps.runs.awake(heardFrom(socket)))) return new Response(null, { status: 204 });
  // Nothing was stopped yet, and nobody may say it was: the caller's run stays as it is.
  const offline = `the host ${entry.machine} is offline and has not confirmed the stop`;
  return json(409, {
    error: `${offline}; it is told to stop when it reconnects`,
  });
}

/**
 * handleHostRuns answers `POST send` with `{login, machine, run}` (202, or 409 when that host is not connected),
 * `GET <id>` with the run's status and usage (404 for no such run), sending again a run its connected host never
 * reported on, and `POST <id>/stop`, which asks the host to end
 * the run and forgets it once it has ended.
 */
export async function handleHostRuns(request: Request, deps: HostRunsDeps): Promise<Response> {
  const url = new URL(request.url);
  const rest = url.pathname.slice(HOST_RUNS_PATH.length);
  if (request.method === "POST" && rest === "send") return send(request, deps);
  if (request.method === "GET" && rest === "online") {
    const { login, machine, since } = Object.fromEntries(url.searchParams);
    // An open socket is not proof: a sleeping computer's stays half-open. Only a hello, ping, or status received after `since` is.
    const tag = login && machine ? hostSocket(deps.sockets(), login, machine)?.tag() : undefined;
    const at = tag?.kind === "runner" ? Math.max(tag.registeredAt ?? 0, tag.heardAt ?? 0) : undefined;
    return json(200, { online: at !== undefined && at > Number(since ?? 0) });
  }
  const [id, action] = rest.split("/").map(decodeURIComponent);
  if (!id) return json(404, { error: "not found" });
  if (request.method === "POST" && action === "stop") return stop(id, deps);
  if (request.method !== "GET" || action !== undefined) return json(404, { error: "not found" });
  const entry = deps.runs.entry(id);
  const socket = entry && hostSocket(deps.sockets(), entry.login, entry.machine);
  const connected = socket !== undefined;
  // A connected host that never reported on a run gets it once more (#259); the cron's read is the timer.
  const again = connected ? deps.runs.due(id) : undefined;
  if (again) socket?.send(JSON.stringify(again));
  // A run failed for want of a status is stopped, in case it reaches the host after all, or still lives there.
  const halt: StopMessage = { type: "stop", id };
  if (deps.runs.giveUp(id) || deps.runs.quieted(id, socket && heardFrom(socket))) socket?.send(JSON.stringify(halt));
  const reading = deps.runs.read(id, connected);
  return reading ? json(200, reading) : json(404, { error: "no such run" });
}

/** ended says whether a run a host still works on is over: it ended, or it was stopped while the host was away. */
const ended = (runs: HostRuns, id: string): boolean =>
  runs.entry(id)?.dropped === true || runs.read(id, true)?.status.state === "ended";

/**
 * hostSocketMessage takes a status a registered host sent about one of its runs, and says whether the text was a
 * status. A status about a run sent to another login or machine changes nothing.
 */
export function hostSocketMessage(socket: HubSocket, text: string, runs: () => HostRuns): boolean {
  const tag = socket.tag();
  if (tag?.kind !== "runner" || !tag.runner) return false;
  const status = parseStatus(text);
  if (!status) return false;
  const stop = () => socket.send(JSON.stringify({ type: "stop", id: status.id } satisfies StopMessage));
  if (!runs().report(tag.login, tag.runner.machine, status)) {
    console.warn("wboard host:", tag.login, tag.runner.machine, "sent a status for a run it was not sent");
    // A run with no entry was ended and forgotten: a host still working on it, as a late start, is told to stop (#374).
    if (status.state !== "ended" && !runs().entry(status.id)) stop();
  } else if (status.state !== "ended" && ended(runs(), status.id)) stop();
  return true;
}

/** sendUnstarted sends a host that just registered the runs it never reported on (#259) and the stops it has to hear. */
export function sendUnstarted(socket: HubSocket, runs: HostRuns): void {
  const tag = socket.tag();
  if (tag?.kind !== "runner" || !tag.runner) return;
  // Stops go first, so a host never has a new run beside a stopped one in the same worktree (#537).
  for (const id of runs.stops(tag.login, tag.runner.machine))
    socket.send(JSON.stringify({ type: "stop", id } satisfies StopMessage));
  for (const run of runs.sendAgain(tag.login, tag.runner.machine)) socket.send(JSON.stringify(run));
}

/**
 * hostText handles one socket message: a ping gets a pong and changes nothing, a host's status is stored, and anything
 * else goes to `hub`. A host whose hello `hub` just accepted, after a reconnect or a restart, gets its unstarted runs.
 */
export function hostText(
  socket: HubSocket,
  text: string,
  runs: () => HostRuns,
  hub: (text: string) => void,
  now: () => number = Date.now,
): void {
  const heard = socket.tag();
  if (heard?.kind === "runner" && heard.runner) socket.retag({ ...heard, heardAt: now() });
  if (isPing(text)) return socket.send(PONG_TEXT);
  if (hostSocketMessage(socket, text, runs)) return;
  const tag = socket.tag();
  const registered = tag?.kind === "runner" && tag.runner !== undefined;
  hub(text);
  if (!registered) sendUnstarted(socket, runs());
}
