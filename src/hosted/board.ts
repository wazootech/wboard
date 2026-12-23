import type { BackendAdapter } from "@/backend/contract.ts";
import { boardDelegations } from "@/hosted/delegation-actions.ts";
import { runActions } from "@/hosted/run-actions.ts";
import type { CloudDeps } from "@/hosted/cloud-start.ts";
import type { FactoryReader } from "@/hosted/factory-stamp.ts";
import type { ModelList } from "@/hosted/models.ts";
import type { PersonBindings } from "@/hosted/person-bindings.ts";
import { cloudActions } from "@/hosted/start-actions.ts";
import type { WebSocket as CfWebSocket } from "@cloudflare/workers-types";
import type { Config } from "@/config/types.ts";
import { viewerTeams } from "@/github/teams.ts";
import { readFactory } from "@/github/factory-read.ts";
import { githubRepoReader } from "@/github/repo-reader.ts";
import { readRepositoryId } from "@/github/repository-id.ts";
import { buildBoard, withFailures } from "@/core/board.ts";
import type { RepositoryIdReader } from "@/core/scm/repository.ts";
import type { Fetch } from "@/core/fetch.ts";
import { boardConfig } from "@/hosted/board-config.ts";
import { placeReads } from "@/hosted/card-place.ts";
import { cardReviews, offBoard } from "@/hosted/off-board.ts";
import type { Session } from "@/hosted/session.ts";
import { provenance, readTaskEvidence, readTaskFailures, readTaskReviews, readTaskSpend } from "@/hosted/spend.ts";
import { boardWords } from "@/web/ndjson.ts";
import { readStoppable, withStops } from "@/hosted/stoppable.ts";
import { readSnapshots, requestTasks } from "@/hosted/tasks.ts";
import { humanMessage } from "@/web/human-message.ts";
import { createMessageClient } from "@/presence/messages.ts";
import { createPresenceClient } from "@/presence/client.ts";
import { PresenceMirror } from "@/presence/holders.ts";
import type { BoardStream, BoardView, WebDeps } from "@/web/server.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";

const INTERNAL = "https://presence.internal";

/** BoardDeps is what one signed-in person's hosted board needs. */
export interface BoardDeps {
  org: string;
  session: Session;
  /** presence is the org's PresenceObject. */
  presence: PresenceStub;
  /** board is this person's BoardObject, which caches their tasks. */
  board: PresenceStub;
  fetch: Fetch;
  /** cloud is set when the Worker can start cloud sessions: Managed Agents is configured and the org key pays. */
  cloud?: CloudBackend;
  /** bindings are the person's saved payer and the org's policy; undefined for a session without an account ID. */
  bindings?: PersonBindings;
  /** factory reads the starting repository's factory at Start; off by default (`WBOARD_FACTORY`). */
  factory?: boolean;
}

/** CloudBackend is the cloud backend and the models the org allows it to run. */
export interface CloudBackend {
  adapter: BackendAdapter;
  models: (config: Config) => Promise<ModelList>;
  /** tools gives sessions the wboard MCP server, with a session-scoped token each (#131). */
  tools?: CloudDeps["tools"];
}

/** repositoryReader reads a work item's repository from GitHub as the person whose token it is. */
export const repositoryReader =
  (token: string, fetcher: Fetch): RepositoryIdReader =>
  (task) =>
    readRepositoryId(task, token, fetcher);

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
 * with their own token, so they see only what GitHub lets them see and use their own rate limit; holders and hosts
 * come from the org's PresenceObject, called with the same token.
 */
export function hostedBoard(deps: BoardDeps): WebDeps {
  const { org, session } = deps;
  const factory: FactoryReader = (repo) => readFactory(repo, session.accessToken, deps.fetch);
  const repositoryId = repositoryReader(session.accessToken, deps.fetch);
  const presence = createPresenceClient(INTERNAL, session.accessToken, toPresence(deps));
  const stream: BoardStream = async (emit) => {
    const config = await boardConfig(org, session.accessToken, deps.fetch);
    const [response, [records, evaluatedAt], spend, reviews, evidence, stops, failures] = await Promise.all([
      requestTasks(deps.board, session.accessToken, config),
      presence.list().then((list) => [list, Date.now()] as const),
      readTaskSpend(org, deps.presence),
      readTaskReviews(org, deps.presence),
      readTaskEvidence(org, deps.presence),
      readStoppable(deps),
      readTaskFailures(org, deps.presence),
    ]);
    const mirror = new PresenceMirror();
    mirror.apply({ type: "snapshot", records });
    const holders = mirror.holders();
    await readSnapshots(response, ({ tasks, readAt, done }) => {
      // Which card a record goes on depends on what this view's tasks say their repositories are.
      const placed = placeReads({ spend, reviews, evidence }, buildBoard(tasks, holders));
      const onCards = cardReviews(placed.reviews.data);
      const built = buildBoard(tasks, holders, placed.spend, onCards, placed.evidence.data);
      const columns = withFailures(withStops(built, stops), failures.data);
      // Only a whole view says which work items have no card; a failed read leaves the page's list as it was.
      const listed = done && !reviews.failed;
      emit({
        columns,
        readAt,
        done,
        ...(listed && { offBoard: offBoard(placed, columns, session.userId) }),
        ...provenance([spend, reviews, evidence], { records: records.length, evaluatedAt }, readAt),
      });
    });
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
    words: boardWords,
    actions: {
      token: session.csrf,
      ...cloudActions({ ...deps, readFactory: factory, readRepositoryId: repositoryId, held: true }, presence),
      delegations: boardDelegations(deps),
      runs: runActions({ ...deps, read: githubRepoReader({ fetch: deps.fetch, token: session.accessToken }) }),
      message: humanMessage(createMessageClient(INTERNAL, session.accessToken, "", toPresence(deps))),
    },
    signOut: "/auth/logout",
    login: session.login,
    teams: () => viewerTeams(session.accessToken, deps.fetch),
  };
}
