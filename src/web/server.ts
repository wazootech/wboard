import { buildBoard, type Column } from "@/core/board.ts";
import { handleAction, type Actions } from "@/web/actions.ts";

const page = await Bun.file(new URL("./page.html", import.meta.url)).text();
// The shared Wazoo tokens, copied from wazoo.dev and served from here so the page needs no network.
const tokens = await Bun.file(new URL("./tokens.css", import.meta.url)).text();

/** BoardSource returns the current board. */
export type BoardSource = () => Promise<Column[]>;

/** Subscribe registers a listener for "the board changed" and returns a function that removes it. */
export type Subscribe = (listener: () => void) => () => void;

/** WebDeps is what the web view serves: the board, and optionally a change feed for live updates. */
export interface WebDeps {
  board: BoardSource;
  subscribe?: Subscribe;
  /** Start and runner listing; absent without a presence server. */
  actions?: Actions;
}

/** cached wraps a source so callers within `ms` of a fetch share its result. A failed fetch is not kept. */
export function cached<T>(source: () => Promise<T>, ms: number, now = Date.now): () => Promise<T> {
  let last: { at: number; value: Promise<T> } | undefined;
  return () => {
    if (!last || now() - last.at > ms) {
      const value = source();
      last = { at: now(), value };
      value.catch(() => (last = undefined));
    }
    return last.value;
  };
}

/** events streams a `change` server-sent event each time the board changes, and a comment every 25s to stay open. */
function events(subscribe: Subscribe): Response {
  let stop = () => {};
  const stream = new ReadableStream<string>({
    start(controller) {
      controller.enqueue("retry: 5000\n\n");
      const off = subscribe(() => controller.enqueue("event: change\ndata: {}\n\n"));
      const ping = setInterval(() => controller.enqueue(": ping\n\n"), 25_000);
      stop = () => (off(), clearInterval(ping));
    },
    cancel: () => stop(),
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
}

/** handle answers one request to the web view. */
export async function handle(request: Request, deps: WebDeps): Promise<Response> {
  const url = new URL(request.url);
  const action = await handleAction(request, deps.actions);
  if (action) return action;
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
  if (url.pathname === "/") {
    // The token goes in the page, so only this page (same Origin) can read it and press Start.
    const html = page.replace("__WBOARD_TOKEN__", deps.actions?.token ?? "");
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  }
  if (url.pathname === "/tokens.css") {
    return new Response(tokens, {
      headers: { "content-type": "text/css; charset=utf-8", "cache-control": "no-cache" },
    });
  }
  if (url.pathname === "/api/events" && deps.subscribe) return events(deps.subscribe);
  if (url.pathname === "/api/board") {
    try {
      return Response.json(await deps.board());
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 });
    }
  }
  return new Response("Not found", { status: 404 });
}

/** serve starts the web view on 127.0.0.1, on the given port or, if it is taken, any free one. */
export function serve(deps: WebDeps, port: number): { url: string; stop: () => void } {
  const start = (at: number) =>
    Bun.serve({ hostname: "127.0.0.1", port: at, idleTimeout: 0, fetch: (request) => handle(request, deps) });
  let server: ReturnType<typeof start>;
  try {
    server = start(port);
  } catch {
    server = start(0);
  }
  return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

/** emptyBoard is the board with no tasks, for tests and first paint. */
export const emptyBoard = (): Column[] => buildBoard([]);
