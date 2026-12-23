import type { DurableObjectState } from "@cloudflare/workers-types";
import type { Config } from "@/config/types.ts";
import { type CachedTasks, type Snapshot, TaskCache } from "@/core/task-cache.ts";
import type { Fetch } from "@/core/fetch.ts";
import { configKey, taskReader } from "@/github/reader.ts";
import { boardWords, streamLines } from "@/web/ndjson.ts";

const TASKS = "tasks";

/** TasksRequest is what the Worker sends a BoardObject: the org's config, read with the person's token. */
export interface TasksRequest {
  config: Config;
}

/** answerTasks answers a TasksRequest from `cache` with a stream of snapshots, reading GitHub with the request's token. */
export async function answerTasks(request: Request, cache: TaskCache, fetcher?: Fetch): Promise<Response> {
  const token = request.headers.get("authorization")?.replace(/^bearer\s+/i, "");
  if (!token) return Response.json({ error: "no token" }, { status: 401 });
  const { config } = (await request.json()) as TasksRequest;
  const reader = taskReader(token, config, fetcher);
  return streamLines<Snapshot>((emit) => cache.read(configKey(config), reader, emit), boardWords);
}

/**
 * BoardObject caches one person's tasks for one org, named `<org>/<login>`. The Worker calls it after checking the
 * person's session and membership, with their token, so GitHub decides what they may see. It stores no token.
 */
export class BoardObject {
  private readonly cache: TaskCache;

  constructor(ctx: DurableObjectState) {
    this.cache = new TaskCache({
      now: Date.now,
      load: () => ctx.storage.kv.get<CachedTasks>(TASKS),
      save: (tasks) => ctx.storage.kv.put(TASKS, tasks),
      background: (work) => ctx.waitUntil(work),
      warn: (error) => console.warn("wboard board cache:", error),
    });
  }

  /** fetch answers a TasksRequest with a stream of snapshots. */
  fetch(request: Request): Promise<Response> {
    return answerTasks(request, this.cache);
  }
}
