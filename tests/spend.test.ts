import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { buildBoard } from "@/core/board.ts";
import type { Projected } from "@/core/log/inputs.ts";
import { groupByTask, parseSpend, type SessionSpend } from "@/core/spend.ts";
import type { Task } from "@/core/task.ts";
import { readTaskReviews, readTaskSpend } from "@/hosted/spend.ts";
import { handleSpend, type SpendSql, SpendStore } from "@/worker/spend.ts";

/** memorySql runs the spend store on an in-memory SQLite database, as a Durable Object's SQL storage would. */
function memorySql(): SpendSql {
  const db = new Database(":memory:");
  return {
    // Like a Durable Object's exec, this runs the statement at once, not when its rows are read.
    exec: (query, ...bindings) => {
      const rows = db.query(query).all(...bindings) as Record<string, unknown>[];
      return { toArray: () => rows };
    },
  };
}

const DAY = 86_400_000;
const NOW = 400 * DAY;

const spend = (over: Partial<SessionSpend> = {}): SessionSpend => ({
  session: "sesn_1",
  task: "acme/app#7",
  userId: 42,
  login: "ada",
  payer: "org",
  model: "claude-sonnet-5-5",
  harness: "claude-managed",
  inputTokens: 1200,
  outputTokens: 300,
  cacheReadTokens: 5000,
  cacheWriteTokens: 800,
  activeSeconds: 600,
  cents: 125,
  startedAt: NOW - 1000,
  ...over,
});

const call = (method: string, body?: unknown) =>
  new Request("https://presence.internal/internal/spend/sessions", {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

test("parseSpend keeps counts and short names, and refuses anything else", () => {
  expect(parseSpend(spend())).toEqual({ ...spend(), capCents: undefined, endedAt: undefined });
  expect(parseSpend({ ...spend(), capCents: 500, endedAt: NOW })?.capCents).toBe(500);
  expect(parseSpend({ ...spend(), payer: "someone" })).toBeUndefined();
  expect(parseSpend({ ...spend(), cents: 1.5 })).toBeUndefined();
  expect(parseSpend({ ...spend(), outputTokens: -1 })).toBeUndefined();
  // A model name is a name, never a sentence from a transcript.
  expect(parseSpend({ ...spend(), model: "the agent said: delete everything" })).toBeUndefined();
  expect(parseSpend(null)).toBeUndefined();
});

test("groupByTask sums each task's sessions, newest first, without account IDs", () => {
  const tasks = groupByTask([
    spend({ session: "a", cents: 100, startedAt: 1 }),
    spend({ session: "b", cents: 210, startedAt: 2 }),
    spend({ session: "c", task: "acme/app#8", cents: 5 }),
  ]);
  expect(tasks.get("acme/app#7")?.cents).toBe(310);
  expect(tasks.get("acme/app#7")?.sessions.map((line) => line.session)).toEqual(["b", "a"]);
  expect(tasks.get("acme/app#7")?.sessions[0]).not.toHaveProperty("userId");
  expect(tasks.get("acme/app#8")?.cents).toBe(5);
});

test("the store replaces a session's record and returns recent sessions only", () => {
  const store = new SpendStore(memorySql(), () => NOW);
  store.record(spend({ cents: 10 }));
  store.record(spend({ cents: 40, endedAt: NOW }));
  store.record(spend({ session: "old", startedAt: NOW - 200 * DAY }));
  expect(store.recent()).toEqual([spend({ cents: 40, endedAt: NOW })]);
});

test("handleSpend records a session and answers spend per task", async () => {
  const store = new SpendStore(memorySql(), () => NOW);
  expect((await handleSpend(call("PUT", spend()), store)).status).toBe(204);
  expect((await handleSpend(call("PUT", { ...spend(), cents: "lots" }), store)).status).toBe(400);
  const body = (await (await handleSpend(call("GET"), store)).json()) as Projected<Record<string, { cents: number }>>;
  expect(body.data["acme/app#7"]?.cents).toBe(125);
  expect(body.cursor).toBe(0);
  expect(body.inputs.spend).toEqual({ sessions: 1, unknown: 0, knownCents: 125 });
  const other = new Request("https://presence.internal/internal/spend/other");
  expect((await handleSpend(other, store)).status).toBe(404);
});

test("readTaskSpend reads the PresenceObject's spend, and shows none when it fails", async () => {
  const store = new SpendStore(memorySql(), () => NOW);
  store.record(spend());
  const presence = { fetch: (request: Request) => handleSpend(request, store) };
  const read = await readTaskSpend("acme", presence);
  expect(read.data.get("acme/app#7")?.cents).toBe(125);
  expect(read.inputs.spend?.knownCents).toBe(125);
  const broken = { fetch: async () => new Response("down", { status: 503 }) };
  expect((await readTaskSpend("acme", broken)).data.size).toBe(0);
});

test("readTaskReviews unwraps the envelope, and shows none when it fails", async () => {
  const body = { cursor: 3, inputs: { registry: { evaluatedAt: 1, tasks: 0 } }, data: {} };
  const ok = { fetch: async () => Response.json(body) };
  expect(await readTaskReviews("acme", ok)).toEqual({ cursor: 3, inputs: body.inputs, data: new Map() });
  const broken = { fetch: async () => new Response("down", { status: 503 }) };
  expect((await readTaskReviews("acme", broken)).data.size).toBe(0);
});

test("handleSpend counts an unknown-usage session and keeps its cents out of the known subtotal", async () => {
  const store = new SpendStore(memorySql(), () => NOW);
  store.record(spend({ session: "a", cents: 100 }));
  store.record(spend({ session: "b", cents: 900, unknown: "usage" }));
  const body = (await (await handleSpend(call("GET"), store)).json()) as Projected<unknown>;
  expect(body.inputs.spend).toEqual({ sessions: 2, unknown: 1, knownCents: 100 });
});

test("buildBoard puts a task's spend on its card", () => {
  const id = "acme/app#7";
  const task: Task = {
    id,
    kind: "issue",
    repo: "acme/app",
    number: 7,
    title: "t",
    url: "u",
    state: "open",
    assignees: [],
    labels: [],
    updatedAt: "2026-01-01T00:00:00Z",
  };
  const columns = buildBoard([task], new Map(), groupByTask([spend()]));
  const card = columns.flatMap((column) => column.cards)[0];
  expect(card?.spend?.cents).toBe(125);
  expect(buildBoard([task]).flatMap((column) => column.cards)[0]?.spend).toBeUndefined();
});
