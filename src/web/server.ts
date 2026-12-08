import { buildBoard, type Column } from "@/core/board.ts";

const page = await Bun.file(new URL("./page.html", import.meta.url)).text();

/** BoardSource returns the current board; the server calls it at most once per cache period. */
export type BoardSource = () => Promise<Column[]>;

/** WebOptions configure the local web view. */
export interface WebOptions {
  port: number;
  /** How long a fetched board is reused, in milliseconds. */
  cacheMs: number;
}

/** cached wraps a board source so callers within `ms` of a fetch share its result. */
export function cached(source: BoardSource, ms: number, now = Date.now): BoardSource {
  let last: { at: number; value: Promise<Column[]> } | undefined;
  return () => {
    if (!last || now() - last.at > ms) {
      const value = source();
      last = { at: now(), value };
      value.catch(() => (last = undefined));
    }
    return last.value;
  };
}

/** handle answers one request to the web view. */
export async function handle(request: Request, board: BoardSource): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
  if (url.pathname === "/") return new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } });
  if (url.pathname === "/api/board") {
    try {
      return Response.json(await board());
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 });
    }
  }
  return new Response("Not found", { status: 404 });
}

/** serve starts the web view on 127.0.0.1, on the given port or, if it is taken, any free one. */
export function serve(source: BoardSource, options: WebOptions): { url: string; stop: () => void } {
  const board = cached(source, options.cacheMs);
  const start = (port: number) =>
    Bun.serve({ hostname: "127.0.0.1", port, fetch: (request) => handle(request, board) });
  let server: ReturnType<typeof start>;
  try {
    server = start(options.port);
  } catch {
    server = start(0);
  }
  return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

/** emptyBoard is the board with no tasks, for tests and first paint. */
export const emptyBoard = (): Column[] => buildBoard([]);
