import { setSystemTime } from "bun:test";
import { dashboard } from "@/hosted/dashboard.ts";
import { BOARD, waiverWorld } from "./waiver-world.ts";

export type World = Awaited<ReturnType<typeof owners>>;

/** repo is GitHub's answer for acme/app, older than every record of the world. */
export const repo = { id: 7, full_name: "acme/app", created_at: "1970-01-02T00:00:00Z" };

/** owners is a world whose person is an org owner, and `github` answers their read of acme/app. */
export async function owners(github = () => Response.json(repo)) {
  const w = await waiverWorld();
  w.sql.exec("DELETE FROM delegations");
  w.gh.orgRole = "admin";
  const reads: string[] = [];
  const answer = { repo: github };
  w.deps.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname !== "/repos/acme/app") return w.githubFetch(input, init);
    reads.push(new Headers(init?.headers).get("authorization") ?? "");
    return answer.repo();
  }) as typeof fetch;
  return { ...w, reads, answer };
}

let clock = Date.now();

/** later moves the clock past the wait between two reports. */
export const later = () => setSystemTime(new Date((clock += 61_000)));

/** ask sends a request a minute and more after the last one, unless `soon`. */
export async function ask(
  w: World,
  path = "/api/backfill",
  headers: Record<string, string> = {},
  method = "GET",
  soon = false,
  body?: unknown,
) {
  if (!soon) later();
  const all = { cookie: await w.cookie(), ...headers };
  const sent = body === undefined ? undefined : JSON.stringify(body);
  const request = new Request(`${BOARD}${path}`, { method, headers: all, body: sent });
  const response = await dashboard("acme", request, path, w.deps);
  const text = await response.text();
  return { status: response.status, headers: response.headers, text };
}

/** storage is everything the org's object holds: each table's definition and rows, and the key-value part. */
export function storage(w: World) {
  const tables = w.sql.exec("SELECT type, name, sql FROM sqlite_master ORDER BY name").toArray() as {
    type: string;
    name: string;
    sql: string;
  }[];
  const rows: Record<string, string[]> = {};
  for (const { type, name } of tables)
    if (type === "table")
      rows[name] = w.sql
        .exec(`SELECT * FROM ${name}`)
        .toArray()
        .map((row) => JSON.stringify(row));
  return { schema: tables.map((t) => `${t.name}: ${t.sql}`), rows, kv: JSON.stringify([...w.kv]) };
}
