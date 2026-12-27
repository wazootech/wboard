import type { ProfileId } from "@/core/profile.ts";
import type { RepoId } from "@/core/scm/types.ts";
import { bearer, type Verify } from "@/presence/auth.ts";
import { InputError, parseInput } from "@/presence/input.ts";
import type { RunnerRegistry } from "@/presence/runners.ts";
import type { PresenceStore } from "@/presence/store.ts";
import type { PresenceEvent } from "@/presence/types.ts";
import { orUnavailable } from "@/presence/unavailable.ts";

/** Broadcast sends one presence change to every watcher. `run` is the only run a release may end, when it is known. */
export type Broadcast = (event: PresenceEvent, run?: string) => void;

/** RouterDeps is what the presence API needs from its host: a store, a verifier, and a way to reach watchers. */
export interface RouterDeps {
  store: PresenceStore;
  runners: RunnerRegistry;
  verify: Verify;
  broadcast: Broadcast;
  /** profileOf names the profile of the account behind a token the host verified, to stamp a lease with its holder. */
  profileOf?: (token: string | undefined) => Promise<ProfileId | undefined>;
  /** repoOf names the repository of the run a session is, when it is a live run of this login on this task (#250). */
  repoOf?: (session: string, task: string, login: string) => RepoId | undefined;
  /** isRun tells whether a session is a run wboard started for this login on this task. */
  isRun?: (session: string, task: string, login: string) => boolean;
  /** left hears of a name a claim is no longer held under. It ends nothing. */
  left?: (task: string) => void;
}

const TASK_PATH = /^\/v1\/presence\/([^/]+)\/([^/]+)\/([0-9]+)$/;

const error = (status: number, message: string) => Response.json({ error: message }, { status });

/** authenticate returns the verified login for a request, a 401 response, or a 503 when GitHub gave no answer. */
export async function authenticate(request: Request, verify: Verify): Promise<string | Response> {
  const token = bearer(request);
  try {
    const login = token ? await verify(token) : undefined;
    return login ?? error(401, "send a GitHub token of an org member as Authorization: Bearer");
  } catch (caught) {
    return orUnavailable(caught);
  }
}

async function put(
  request: Request,
  login: string,
  profile: ProfileId | undefined,
  task: string,
  deps: RouterDeps,
): Promise<Response> {
  let input;
  try {
    input = parseInput(task, await request.json().catch(() => null));
  } catch (caught) {
    if (caught instanceof InputError) return error(400, caught.message);
    throw caught;
  }
  const stamped = deps.isRun?.(input.session, input.task, login) ? { ...input, run: true as const } : input;
  const result = deps.store.put(login, stamped, profile, deps.repoOf?.(input.session, input.task, login));
  if (!result.ok) return Response.json({ error: "held", holder: result.holder }, { status: 409 });
  for (const old of result.left) deps.left?.(old);
  deps.broadcast({ type: "put", record: result.record });
  return Response.json(result.record);
}

function release(request: Request, login: string, profile: ProfileId | undefined, task: string, deps: RouterDeps) {
  const session = new URL(request.url).searchParams.get("session") ?? undefined;
  let run: string | undefined;
  const result = deps.store.release(login, task, profile, session, (held) => (run = held.repo && held.session));
  if (result === "forbidden") return error(403, "only the holder's login may release this work item");
  if (result === "unclear") {
    const mine = deps.store.list().filter((r) => r.task === task && r.login === login);
    const runs = mine.map((r) => r.session).join(", ");
    const how = "with --session on the command line, or wboard_release's session argument";
    return error(409, `nothing was released: name the run that holds ${task} (${runs}), ${how}`);
  }
  if (result === "released") deps.broadcast({ type: "release", task }, run);
  return new Response(null, { status: 204 });
}

/** handlePresence answers the presence API. WebSocket upgrades are left to the host; this returns 404 for them. */
export async function handlePresence(request: Request, deps: RouterDeps): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/healthz") return new Response("ok");
  const login = await authenticate(request, deps.verify);
  if (login instanceof Response) return login;
  if (url.pathname === "/v1/presence" && request.method === "GET") return Response.json(deps.store.list());
  if (url.pathname === "/v1/whoami" && request.method === "GET") return Response.json({ login });
  if (url.pathname === "/v1/runners" && request.method === "GET") return Response.json(deps.runners.list(login));
  if (url.pathname === "/v1/start" && request.method === "POST") {
    const result = deps.runners.start(login, await request.json().catch(() => null));
    return result.ok ? new Response(null, { status: 202 }) : error(result.status, result.error);
  }
  const match = TASK_PATH.exec(url.pathname);
  if (!match) return error(404, "not found");
  const task = `${decodeURIComponent(match[1] ?? "")}/${decodeURIComponent(match[2] ?? "")}#${match[3]}`.toLowerCase();
  if (request.method !== "PUT" && request.method !== "DELETE") return error(405, "method not allowed");
  const profile = await deps.profileOf?.(bearer(request));
  if (request.method === "PUT") return put(request, login, profile, task, deps);
  return release(request, login, profile, task, deps);
}
