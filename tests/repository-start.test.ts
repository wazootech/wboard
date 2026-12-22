import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { GITHUB } from "@/core/scm/github.ts";
import { hostedBoard } from "@/hosted/board.ts";
import { handleAction } from "@/web/actions.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const MODEL = "claude-sonnet-5-5";
const TOKEN = "gho_secret";
afterEach(() => mock.restore());

/** world is a signed-in person's hosted board over a real PresenceObject. Its org is its own: wboard.yml is cached by org. */
function world(repository: () => Response) {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const sql = memorySql();
  const kv = new Map<string, unknown>();
  const storage = {
    sql,
    transactionSync: sql.transactionSync,
    kv: { get: (k: string) => kv.get(k), put: (k: string, v: unknown) => void kv.set(k, v) },
    setAlarm() {},
    deleteAlarm() {},
  };
  const state = { storage, getWebSockets: () => [], acceptWebSocket() {} } as unknown as DurableObjectState;
  const object = new PresenceObject(state, { SESSION_SECRET: "ef".repeat(32) });
  const reads: string[] = [];
  const fetch = (async (input: string | URL | Request) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    if (path === "/user") return Response.json({ login: "ada", id: 42 });
    if (path.startsWith("/orgs/")) return new Response(null, { status: 204 });
    if (path !== "/repos/acme/app") return new Response("sources:\n  - project: 1\n");
    reads.push(path);
    return repository();
  }) as typeof globalThis.fetch;
  // The object checks the person's token itself, with the global fetch.
  spyOn(globalThis, "fetch").mockImplementation(fetch);
  const adapter = new FakeAdapter();
  const { actions } = hostedBoard({
    org: "registry-cloud",
    session: { login: "ada", userId: 42, csrf: "t", accessToken: TOKEN, expiresAt: Date.now() + 60_000 },
    presence: object,
    board: object,
    fetch,
    cloud: { adapter, models: async () => ({ models: [{ id: MODEL, name: "Sonnet" }] }) },
  });
  /** start presses Start as the page does, with whatever else a client cares to send. */
  const start = async (extra: object = {}) => {
    const body = JSON.stringify({ runner: "cloud", task: "acme/app#7", harness: MODEL, ...extra });
    const headers = { "x-wboard-token": "t", "content-type": "application/json", origin: "https://board.test" };
    const request = new Request("https://board.test/api/start", { method: "POST", headers, body });
    const response = await handleAction(request, { ...actions!, terms: undefined });
    return response!.status;
  };
  const registry = new RepositoryRegistry(sql);
  const stored = () => sql.exec("SELECT binding_id FROM repository_bindings").toArray();
  /** runs are the reserved runs' own IDs. */
  const runs = () =>
    sql
      .exec("SELECT id FROM sessions")
      .toArray()
      .map((row) => String((row as { id: unknown }).id));
  return { start, stored, runs, registry, reads, adapter, warn };
}

const found = () => Response.json({ id: 7, full_name: "Acme/Renamed", created_at: "2020-01-02T03:04:05Z" });

describe("a Start records its repository (#250)", () => {
  test("a cloud Start stores GitHub's ID and current name with one read, never a client's ID", async () => {
    const w = world(found);
    expect(await w.start({ repositoryId: "999", id: "999", binding: { id: "999" }, runId: "ws_client" })).toBe(202);
    expect(w.stored()).toEqual([{ binding_id: "7" }]);
    expect(w.registry.byBinding({ provider: GITHUB, id: "7" })!.names).toMatchObject([{ name: "Acme/Renamed" }]);
    expect(w.reads).toHaveLength(1);
    const run = w.runs()[0]!;
    expect(w.runs()).toHaveLength(1);
    expect(w.registry.byRun(run)).toMatchObject({ askedName: "acme/app" });
    const made = w.registry.byId(w.registry.byRun(run)!.repo)!.providerCreatedAt;
    expect(made).toBe(Date.parse("2020-01-02T03:04:05Z"));
  });

  test.each([
    ["is refused", () => Response.json({ id: 7, full_name: "acme/app" }, { status: 403 })],
    ["answers something else", () => Response.json({ id: "7" })],
    [
      "fails",
      (): Response => {
        throw new Error(`network: acme/app ${TOKEN}`);
      },
    ],
  ])("when the read %s the Start goes on, records nothing, and logs no name or token", async (_, answer) => {
    const w = world(answer);
    expect(await w.start()).toBe(202);
    expect(w.adapter.sessions.size).toBe(1);
    expect(w.stored()).toEqual([]);
    expect(w.warn).toHaveBeenCalledTimes(1);
    const line = w.warn.mock.calls.flat().join(" ");
    expect(line).toContain("repository not recorded");
    expect(line).not.toMatch(new RegExp(`${TOKEN}|acme|app`));
  });
});
