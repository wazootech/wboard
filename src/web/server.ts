import type { OffBoard } from "@/hosted/off-board.ts";
import { buildBoard, type Column } from "@/core/board.ts";
import { serveFetch } from "@/core/http/node-server.ts";
import type { Inputs } from "@/core/log/inputs.ts";
import { handleAction, type Actions } from "@/web/actions.ts";
import { FAVICON, PAGE, TOKENS } from "@/web/assets.ts";
import { escapeHtml } from "@/web/html.ts";
import { NDJSON, ownWords, streamLines, type Words } from "@/web/ndjson.ts";

/** BoardSource returns the current board. */
export type BoardSource = () => Promise<Column[]>;

/** BoardView is one line of a streamed board: the columns so far, when their tasks were read, and whether it is done. */
export interface BoardView {
  columns: Column[];
  /** offBoard is the viewer's own overridable decisions no card shows; hosted only, on a whole view. */
  offBoard?: OffBoard[];
  /** readAt is when the tasks were read from GitHub, in milliseconds since the epoch. */
  readAt: number;
  done: boolean;
  /** cursor is the event log position the board's spend and reviews reflect (holders come from the presence snapshot in `inputs`). */
  cursor?: number;
  /** inputs names what the board read besides the log: presence, registry, spend, and the GitHub facts. */
  inputs?: Inputs;
}

/** BoardStream sends board views as tasks arrive, ending with a done one. */
export type BoardStream = (emit: (view: BoardView) => void) => Promise<void>;

/** Subscribe registers a listener for "the board changed" and returns a function that removes it. */
export type Subscribe = (listener: () => void) => () => void;

/** WebDeps is what the web view serves: the board, and optionally a change feed for live updates. */
export interface WebDeps {
  board: BoardSource;
  /** stream sends the board a band at a time, for a request that accepts JSON lines. Without it, one line is sent. */
  stream?: BoardStream;
  subscribe?: Subscribe;
  /** Start and host listing; absent without a presence server. */
  actions?: Actions;
  /** Where the page's Sign out link goes; absent when there is nothing to sign out of, as in wboard web. */
  signOut?: string;
  /** The signed-in GitHub login, put in the page's Feedback link and used for the title's count; empty if wboard web could not look it up. */
  login?: string;
  /** The teams the signed-in person belongs to, as "org/slug", for the title's count; [] when it cannot tell. */
  teams?: () => Promise<string[]>;
  /** words is what the page says of a board that failed to load; the error itself without it. */
  words?: Words;
}

/** events streams a `change` server-sent event each time the board changes, and a comment every 25s to stay open. */
function events(subscribe: Subscribe): Response {
  let stop = () => {};
  // Bytes, not strings: Workers only stream bytes.
  const bytes = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string) => controller.enqueue(bytes.encode(text));
      send("retry: 5000\n\n");
      const off = subscribe(() => send("event: change\ndata: {}\n\n"));
      const ping = setInterval(() => send(": ping\n\n"), 25_000);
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
    const teams = (await deps.teams?.().catch(() => [])) ?? [];
    const html = PAGE.replace("__WBOARD_TOKEN__", escapeHtml(deps.actions?.token ?? ""))
      .replace("__WBOARD_SIGNOUT__", escapeHtml(deps.signOut ?? ""))
      .replace("__WBOARD_LOGIN__", escapeHtml(deps.login ?? ""))
      .replace("__WBOARD_TEAMS__", escapeHtml(teams.join(",")));
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  }
  if (url.pathname === "/favicon.svg") {
    return new Response(FAVICON, {
      headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" },
    });
  }
  if (url.pathname === "/tokens.css") {
    return new Response(TOKENS, {
      headers: { "content-type": "text/css; charset=utf-8", "cache-control": "no-cache" },
    });
  }
  if (url.pathname === "/api/events" && deps.subscribe) return events(deps.subscribe);
  if (url.pathname === "/api/board" && request.headers.get("accept")?.includes(NDJSON)) {
    const stream: BoardStream =
      deps.stream ?? (async (emit) => emit({ columns: await deps.board(), readAt: Date.now(), done: true }));
    return streamLines(stream, deps.words);
  }
  if (url.pathname === "/api/board") {
    try {
      return Response.json(await deps.board());
    } catch (error) {
      return Response.json({ error: (deps.words ?? ownWords)(error) }, { status: 502 });
    }
  }
  return new Response("Not found", { status: 404 });
}

/** serve starts the web view on 127.0.0.1, on the given port or, if it is taken, any free one. */
export async function serve(deps: WebDeps, port: number): Promise<{ url: string; stop: () => void }> {
  const start = (at: number) => serveFetch((request) => handle(request, deps), { hostname: "127.0.0.1", port: at });
  const server = await start(port).catch(() => start(0));
  return { url: `http://127.0.0.1:${server.port}`, stop: server.stop };
}

/** emptyBoard is the board with no tasks, for tests and first paint. */
export const emptyBoard = (): Column[] => buildBoard([]);
