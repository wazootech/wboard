import type { WebSocket as CfWebSocket } from "@cloudflare/workers-types";
import type { Config } from "@/config/types.ts";
import { buildBoard } from "@/core/board.ts";
import type { Task } from "@/core/task.ts";
import { createGitHub, type Fetch } from "@/github/client.ts";
import { collectTasks } from "@/github/sources.ts";
import { fetchBoardConfig } from "@/hosted/board-config.ts";
import type { Session } from "@/hosted/session.ts";
import { createPresenceClient } from "@/presence/client.ts";
import { PresenceMirror } from "@/presence/holders.ts";
import { keyedCache } from "@/web/cache.ts";
import type { WebDeps } from "@/web/server.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";

const INTERNAL = "https://presence.internal";
const configs = keyedCache<Config>(60_000);
const tasks = keyedCache<Task[]>(30_000);

/** boardConfig reads the org's `wboard.yml` with a person's token, shared across people for a minute. */
export const boardConfig = (org: string, token: string, fetcher: Fetch): Promise<Config> =>
  configs(org, () => fetchBoardConfig(org, token, fetcher));

/** BoardDeps is what one signed-in person's hosted board needs. */
export interface BoardDeps {
  org: string;
  session: Session;
  /** presence is the org's PresenceObject. */
  presence: PresenceStub;
  fetch: Fetch;
}

/** toPresence sends a request to the org's PresenceObject as the signed-in person, so its own checks apply. */
const toPresence =
  (deps: BoardDeps): Fetch =>
  (input, init) => {
    const request = new Request(input, init);
    request.headers.set(ORG_HEADER, deps.org);
    return deps.presence.fetch(request);
  };

/** liveFeed calls a listener each time the org's presence changes, through a WebSocket to its PresenceObject. */
function liveFeed(deps: BoardDeps): NonNullable<WebDeps["subscribe"]> {
  return (listener) => {
    let closed = false;
    let socket: CfWebSocket | undefined;
    const headers = { authorization: `bearer ${deps.session.accessToken}`, upgrade: "websocket" };
    void toPresence(deps)(`${INTERNAL}/v1/events`, { headers })
      .then((response) => {
        const ws = (response as unknown as { webSocket?: CfWebSocket | null }).webSocket;
        if (!ws) return;
        ws.accept();
        if (closed) return ws.close(1000, "done");
        socket = ws;
        ws.addEventListener("message", () => listener());
      })
      .catch(() => {});
    return () => {
      closed = true;
      socket?.close(1000, "done");
    };
  };
}

/**
 * hostedBoard is the web view's data for one signed-in person. Tasks are read from GitHub with their own token, so
 * they see only what GitHub lets them see and use their own rate limit; holders and runners come from the org's
 * PresenceObject, called with the same token.
 */
export function hostedBoard(deps: BoardDeps): WebDeps {
  const { org, session } = deps;
  const presence = createPresenceClient(INTERNAL, session.accessToken, toPresence(deps));
  const github = createGitHub(session.accessToken, deps.fetch);
  const board = async () => {
    const config = await boardConfig(org, session.accessToken, deps.fetch);
    const [list, records] = await Promise.all([
      tasks(`${org}\n${session.login}`, () => collectTasks(github, config)),
      presence.list(),
    ]);
    const mirror = new PresenceMirror();
    mirror.apply({ type: "snapshot", records });
    return buildBoard(list, mirror.holders());
  };
  return {
    board,
    subscribe: liveFeed(deps),
    actions: { token: session.csrf, runners: () => presence.runners(), start: (request) => presence.start(request) },
    signOut: "/auth/logout",
  };
}
