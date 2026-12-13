import type { DurableObjectState } from "@cloudflare/workers-types";
import type { Config } from "@/config/types.ts";
import { type CachedTasks, type Snapshot, TaskCache, type TaskReader } from "@/core/task-cache.ts";
import { createGitHub, type Fetch } from "@/github/client.ts";
import { refreshLists } from "@/github/refresh.ts";
import { readLists } from "@/github/sources.ts";

const TASKS = "tasks";

/** TasksRequest is what the Worker sends a BoardObject: the org's config, read with the person's token. */
export interface TasksRequest {
  config: Config;
}

/** taskReader reads one person's tasks from GitHub with their token. */
export function taskReader(token: string, config: Config, fetcher?: Fetch): TaskReader {
  const github = createGitHub(token, fetcher);
  return {
    full: (onLists) => readLists(github, config, onLists),
    changed: (lists, since) => refreshLists(github, config, lists, since),
  };
}

/** configKey names what a config reads, so a changed `wboard.yml` reads afresh. */
export const configKey = (config: Config): string =>
  JSON.stringify({ org: config.org, sources: config.sources, fields: config.fields });

/**
 * streamSnapshots answers with one JSON line per snapshot, as `read` sends them, ending with a done one or an
 * `{"error": …}` line.
 */
export function streamSnapshots(read: (emit: (snapshot: Snapshot) => void) => Promise<void>): Response {
  const bytes = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const line = (value: unknown) => controller.enqueue(bytes.encode(`${JSON.stringify(value)}\n`));
      try {
        await read(line);
      } catch (error) {
        line({ error: error instanceof Error ? error.message : String(error) });
      }
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
}

/** answerTasks answers a TasksRequest from `cache` with a stream of snapshots, reading GitHub with the request's token. */
export async function answerTasks(request: Request, cache: TaskCache, fetcher?: Fetch): Promise<Response> {
  const token = request.headers.get("authorization")?.replace(/^bearer\s+/i, "");
  if (!token) return Response.json({ error: "no token" }, { status: 401 });
  const { config } = (await request.json()) as TasksRequest;
  const reader = taskReader(token, config, fetcher);
  return streamSnapshots((emit) => cache.read(configKey(config), reader, emit));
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
