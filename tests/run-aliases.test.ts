import { describe, expect, test } from "bun:test";
import { aliasNote } from "@/core/alias.ts";
import { addressKey, parseAddress } from "@/core/message.ts";
import { createMessageTools } from "@/mcp/message-tools.ts";
import { createMessageClient, type LiveRun } from "@/presence/messages.ts";
import { isRunsPath } from "@/worker/runs-route.ts";
import { handleMessagesApi, isMessagesApi } from "@/worker/messages-api.ts";
import { MessageStore } from "@/worker/messages.ts";
import { profileOf } from "./fixtures/message-org.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const live: LiveRun[] = [{ id: "ws_1", login: "ada", task: "acme/app#1", harness: "claude" } as LiveRun];

const api = (token: string) => {
  const store = new MessageStore(memorySql(), () => 1);
  const registry = { held: [], live: [] };
  const people: Record<string, { login: string; userId: number }> = { ok: { login: "ada", userId: 1 } };
  const profiles = {
    of: (who: { login: string }) => profileOf(who.login),
    login: () => undefined,
    account: () => undefined,
    has: () => false,
    name: () => undefined,
  };
  const deps = { identify: async (t: string) => people[t], registry: () => registry, store: () => store, profiles };
  return (path: string) =>
    handleMessagesApi(new Request(`https://p.test${path}`, { headers: { authorization: `Bearer ${token}` } }), deps);
};

describe("the run aliases", () => {
  test("the alias lists the same text and logs one line per call; the new name logs none", async () => {
    const notes: string[] = [];
    const client = { runs: async () => live } as unknown as ReturnType<typeof createMessageClient>;
    const tools = createMessageTools({ messages: () => client, note: (line) => void notes.push(line) });
    const call = (name: string) => tools.find((tool) => tool.name === name)?.run({}) as Promise<string>;
    const runs = await call("wboard_runs");
    expect(runs).toStartWith("run:ws_1 ada");
    expect(notes).toEqual([]);
    expect(await call("wboard_sessions")).toBe(runs);
    expect(notes).toEqual(["wboard: alias wboard_sessions used"]);
    expect(aliasNote("wboard_runs")).toBeUndefined();
    expect(tools.find((tool) => tool.name === "wboard_sessions")?.description).toStartWith(
      "Deprecated alias of wboard_runs",
    );
  });

  test("both routes answer the same body, and an unknown token is refused on both", async () => {
    const good = api("ok");
    const [a, b] = [await good("/v1/runs"), await good("/v1/sessions")];
    expect(a.status).toBe(200);
    expect(await a.json()).toEqual(await b.json());
    expect(isMessagesApi("/v1/runs") && isMessagesApi("/v1/sessions")).toBe(true);
    const bad = api("nope");
    expect((await bad("/v1/runs")).status).toBe(401);
    expect((await bad("/v1/sessions")).status).toBe(401);
  });

  test("both internal prefixes reach the runs route", () => {
    expect(isRunsPath("/internal/runs/ws_1")).toBe(true);
    expect(isRunsPath("/internal/sessions/ws_1")).toBe(true);
    expect(isRunsPath("/internal/spend/")).toBe(false);
  });

  test("run:<id> and session:<id> parse to one address", () => {
    expect(parseAddress("run:ws_1")).toEqual(parseAddress("session:ws_1"));
    expect(addressKey(parseAddress("run:ws_1") ?? { kind: "task", id: "x" })).toBe("session:ws_1");
  });

  test("the client falls back to /v1/sessions once on a 404, and never loops", async () => {
    const seen: string[] = [];
    const respond = (status: number, body: unknown) => Response.json(body, { status });
    const fetcher = async (url: string) => {
      seen.push(new URL(url).pathname);
      return url.endsWith("/v1/runs") ? respond(404, {}) : respond(200, live);
    };
    expect(await createMessageClient("https://p.test", "t", "s", fetcher).runs()).toEqual(live);
    expect(seen).toEqual(["/v1/runs", "/v1/sessions"]);
    seen.length = 0;
    const dead = async (url: string) => (seen.push(url), respond(404, {}));
    await expect(createMessageClient("https://p.test", "t", "s", dead).runs()).rejects.toThrow("404");
    expect(seen).toHaveLength(2);
  });
});
