import type { BackendAdapter } from "@/backend/contract.ts";
import { hostAdapter } from "@/backend/host-adapter.ts";
import { boardDelegations } from "@/hosted/delegation-actions.ts";
import { CLOUD_RUNNER, type CloudDeps, cloudRunner } from "@/hosted/cloud-start.ts";
import { cloudStartWithTerms, cloudTerms } from "@/hosted/cloud-terms.ts";
import { type HostStartDeps, startOnHost } from "@/hosted/host-start.ts";
import type { ModelList } from "@/hosted/models.ts";
import type { PersonBindings } from "@/hosted/person-bindings.ts";
import type { PresenceClient } from "@/presence/client.ts";
import type { Actions, StartRequest } from "@/web/actions.ts";
import { hostLinkFor } from "@/worker/host-link.ts";
import { internalFor } from "@/worker/internal.ts";
import type { WebSocket as CfWebSocket } from "@cloudflare/workers-types";
import type { Config } from "@/config/types.ts";
import { viewerTeams } from "@/github/teams.ts";
import { buildBoard } from "@/core/board.ts";
import type { Fetch } from "@/github/client.ts";
import { IMPLICIT_POLICY, policyOf } from "@/backend/org-policy.ts";
import { currentStamp } from "@/hosted/definition-stamp.ts";
import { type ConfigRead, fetchBoardConfigWithSource } from "@/hosted/board-config.ts";
import type { Session } from "@/hosted/session.ts";
import { provenance, readTaskReviews, readTaskSpend } from "@/hosted/spend.ts";
import { readSnapshots, requestTasks } from "@/hosted/tasks.ts";
import { humanMessage } from "@/web/human-message.ts";
import { createMessageClient } from "@/presence/messages.ts";
import { createPresenceClient } from "@/presence/client.ts";
import { PresenceMirror } from "@/presence/holders.ts";
import { keyedCache } from "@/web/cache.ts";
import type { BoardStream, BoardView, WebDeps } from "@/web/server.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";

const INTERNAL = "https://presence.internal";
const configs = keyedCache<ConfigRead>(60_000);

/** boardConfig reads the org's `wboard.yml` with a person's token, shared across people for a minute. */
export const boardConfig = async (org: string, token: string, fetcher: Fetch): Promise<Config> =>
  (await boardConfigRead(org, token, fetcher)).config;

/** boardConfigRead is boardConfig with the hash of the file's raw bytes beside it. */
export const boardConfigRead = (org: string, token: string, fetcher: Fetch): Promise<ConfigRead> =>
  configs(org, () => fetchBoardConfigWithSource(org, token, fetcher));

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
}

/** CloudBackend is the cloud backend and the models the org allows it to run. */
export interface CloudBackend {
  adapter: BackendAdapter;
  models: (config: Config) => Promise<ModelList>;
  /** tools gives sessions the wboard MCP server, with a session-scoped token each (#131). */
  tools?: CloudDeps["tools"];
}

/**
 * cloudActions adds the cloud to Start's hosts, and sends a cloud Start to cloudStart instead of a host, once
 * paidStart has settled who pays (#93).
 */
function cloudActions(deps: BoardDeps, presence: PresenceClient): Pick<Actions, "runners" | "start" | "terms"> {
  const { cloud, session, org } = deps;
  const plain = (request: StartRequest) => presence.start(request);
  const internal = internalFor(org, deps.presence);
  // A Start on a host that can run headless enters the review loop (#256); otherwise it opens the harness as before.
  const stamp = () =>
    currentStamp({
      read: () => boardConfigRead(org, session.accessToken, deps.fetch),
      payer: async () => (deps.bindings ? policyOf(await deps.bindings.orgBindings()) : IMPLICIT_POLICY),
    });
  const hosts: HostStartDeps = {
    session,
    adapter: hostAdapter(hostLinkFor(org, deps.presence)),
    internal,
    presence,
    now: Date.now,
    stamp,
  };
  const local = {
    runners: () => presence.runners(),
    start: (request: StartRequest) => startOnHost(hosts, request, plain),
  };
  if (!cloud) return local;
  const models = async () => cloud.models(await boardConfig(org, session.accessToken, deps.fetch));
  const { adapter, tools } = cloud;
  const cloudDeps: CloudDeps = { session, adapter, internal, presence, models, now: Date.now, tools, stamp };
  return {
    runners: async () => {
      const [runners, own] = await Promise.all([local.runners(), cloudRunner(cloudDeps).catch(() => undefined)]);
      return own && own.harnesses.length > 0 ? [own, ...runners] : runners;
    },
    start: async (request) => {
      if (request.runner !== CLOUD_RUNNER) return local.start(request);
      return cloudStartWithTerms(cloudDeps, deps.bindings, request);
    },
    terms: (request) => cloudTerms(cloudDeps, deps.bindings, request),
  };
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
 * with their own token, so they see only what GitHub lets them see and use their own rate limit; holders and hosts
 * come from the org's PresenceObject, called with the same token.
 */
export function hostedBoard(deps: BoardDeps): WebDeps {
  const { org, session } = deps;
  const presence = createPresenceClient(INTERNAL, session.accessToken, toPresence(deps));
  const stream: BoardStream = async (emit) => {
    const config = await boardConfig(org, session.accessToken, deps.fetch);
    const [response, [records, evaluatedAt], spend, reviews] = await Promise.all([
      requestTasks(deps.board, session.accessToken, config),
      presence.list().then((list) => [list, Date.now()] as const),
      readTaskSpend(org, deps.presence),
      readTaskReviews(org, deps.presence),
    ]);
    const mirror = new PresenceMirror();
    mirror.apply({ type: "snapshot", records });
    const holders = mirror.holders();
    await readSnapshots(response, ({ tasks, readAt, done }) =>
      emit({
        columns: buildBoard(tasks, holders, spend.data, reviews.data),
        readAt,
        done,
        ...provenance([spend, reviews], { records: records.length, evaluatedAt }, readAt),
      }),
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
    actions: {
      token: session.csrf,
      ...cloudActions(deps, presence),
      delegations: boardDelegations(deps),
      message: humanMessage(createMessageClient(INTERNAL, session.accessToken, "", toPresence(deps))),
    },
    signOut: "/auth/logout",
    login: session.login,
    teams: () => viewerTeams(session.accessToken, deps.fetch),
  };
}
