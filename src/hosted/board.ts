import type { WebSocket as CfWebSocket } from "@cloudflare/workers-types";
import type { Config } from "@/config/types.ts";
import { buildBoard } from "@/core/board.ts";
import type { Fetch } from "@/github/client.ts";
import { fetchBoardConfig } from "@/hosted/board-config.ts";
import type { Session } from "@/hosted/session.ts";
import { readTaskSpend } from "@/hosted/spend.ts";
import { readSnapshots, requestTasks } from "@/hosted/tasks.ts";
import { createPresenceClient } from "@/presence/client.ts";
import { PresenceMirror } from "@/presence/holders.ts";
import { keyedCache } from "@/web/cache.ts";
import type { BoardStream, BoardView, WebDeps } from "@/web/server.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";

const INTERNAL = "https://presence.internal";
const configs = keyedCache<Config>(60_000);

/** boardConfig reads the org's `wboard.yml` with a person's token, shared across people for a minute. */
export const boardConfig = (org: string, token: string, fetcher: Fetch): Promise<Config> =>
  configs(org, () => fetchBoardConfig(org, token, fetcher));

/** BoardDeps is what one signed-in person's hosted board needs. */
export interface BoardDeps {
  org: string;
  session: Session;
  /** presence is the org's PresenceObject. */
  presence: PresenceStub;
  /** board is this person's BoardObject, which caches their tasks. */
  board: PresenceStub;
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
 * hostedBoard is the web view's data for one signed-in person. Tasks come from their BoardObject, which reads GitHub
 * with their own token, so they see only what GitHub lets them see and use their own rate limit; holders and runners
 * come from the org's PresenceObject, called with the same token.
 */
export function hostedBoard(deps: BoardDeps): WebDeps {
  const { org, session } = deps;
  const presence = createPresenceClient(INTERNAL, session.accessToken, toPresence(deps));
  const stream: BoardStream = async (emit) => {
    const config = await boardConfig(org, session.accessToken, deps.fetch);
    const [response, records, spend] = await Promise.all([
      requestTasks(deps.board, session.accessToken, config),
      presence.list(),
      readTaskSpend(org, deps.presence),
    ]);
    const mirror = new PresenceMirror();
    mirror.apply({ type: "snapshot", records });
    const holders = mirror.holders();
    await readSnapshots(response, ({ tasks, readAt, done }) =>
      emit({ columns: buildBoard(tasks, holders, spend), readAt, done }),
    );
  };
  const board = async () => {
    let last: BoardView | undefined;
    await stream((view) => (last = view));
    return last?.columns ?? [];
  };
  return {
    board,
    stream,
    subscribe: liveFeed(deps),
    actions: { token: session.csrf, runners: () => presence.runners(), start: (request) => presence.start(request) },
    signOut: "/auth/logout",
    login: session.login,
  };
}
