import { Said } from "@/core/scm/transient.ts";
import { WebSocket } from "ws";
import { parseTaskId } from "@/core/task.ts";
import type { Fetch } from "@/core/fetch.ts";
import type { RunnerInfo } from "@/presence/runners.ts";
import {
  readEvent,
  readRecord,
  type PresenceEvent,
  type PresenceInput,
  type PresenceRecord,
} from "@/presence/types.ts";

/**
 * PresenceError is a refused or failed presence call. `holder` is set when another holder has the task, and `status`
 * is the server's HTTP status when it answered.
 */
export class PresenceError extends Said {
  constructor(
    message: string,
    readonly holder?: PresenceRecord,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** PresenceClient talks to a presence server with a GitHub token. */
export interface PresenceClient {
  list(): Promise<PresenceRecord[]>;
  put(input: PresenceInput): Promise<PresenceRecord>;
  /** release lets go of a task: the lease of `session` when it is given. */
  release(task: string, session?: string): Promise<void>;
  /** whoami returns the login the server verified for this token. */
  whoami(): Promise<{ login: string }>;
  /** runners lists your own connected hosts (wire name: runners). */
  runners(): Promise<RunnerInfo[]>;
  /** start asks one of your hosts to start a harness on a task. */
  start(request: { runner: string; task: string; harness: string }): Promise<void>;
  /** watch calls `onEvent` for each change until the returned function is called. */
  watch(onEvent: (event: PresenceEvent) => void): () => void;
}

function taskPath(task: string): string {
  const parsed = parseTaskId(task);
  if (!parsed) throw new PresenceError(`not a work item ID: ${task} (expected owner/repo#123)`);
  return `/v1/presence/${parsed.owner}/${parsed.repo}/${parsed.number}`;
}

/** createPresenceClient returns a client for the server at `base`. */
export function createPresenceClient(base: string, token: string, fetcher: Fetch = fetch): PresenceClient {
  const headers = { authorization: `bearer ${token}`, "content-type": "application/json", "user-agent": "wboard" };
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetcher(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.ok) return response;
    const detail = (await response.json().catch(() => ({}))) as { error?: unknown; holder?: PresenceRecord };
    if (response.status === 409 && detail.holder) {
      const who = detail.holder.agent ? `${detail.holder.agent} via ${detail.holder.login}` : detail.holder.login;
      throw new PresenceError(`already held by ${who}`, detail.holder);
    }
    throw new PresenceError(`presence server: HTTP ${response.status} ${String(detail.error ?? "")}`.trim());
  };
  return {
    list: async () => ((await (await call("GET", "/v1/presence")).json()) as PresenceRecord[]).map(readRecord),
    put: async (input) =>
      readRecord(
        (await (await call("PUT", taskPath(input.task), { ...input, phase: input.activity })).json()) as PresenceRecord,
      ),
    release: async (task, session) => {
      const query = session ? `?${new URLSearchParams({ session })}` : "";
      await call("DELETE", taskPath(task) + query);
    },
    whoami: async () => (await (await call("GET", "/v1/whoami")).json()) as { login: string },
    runners: async () => (await (await call("GET", "/v1/runners")).json()) as RunnerInfo[],
    start: async (request) => void (await call("POST", "/v1/start", request)),
    watch(onEvent) {
      let closed = false;
      let socket: WebSocket | undefined;
      const open = () => {
        if (closed) return;
        socket = new WebSocket(`${base.replace(/^http/, "ws")}/v1/events`, { headers });
        socket.on("error", () => {});
        socket.onmessage = (message) => onEvent(readEvent(JSON.parse(String(message.data)) as PresenceEvent));
        socket.onclose = () => void setTimeout(open, 5_000);
      };
      open();
      return () => ((closed = true), socket?.close());
    },
  };
}
