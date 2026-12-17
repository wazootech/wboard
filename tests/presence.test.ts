import { sessionUrl } from "@/backend/managed-agents-map.ts";
import { describe, expect, test } from "bun:test";
import { githubVerifier } from "@/presence/auth.ts";
import { PresenceMirror } from "@/presence/holders.ts";
import { InputError, parseInput } from "@/presence/input.ts";
import { handlePresence, type RouterDeps } from "@/presence/router.ts";
import { RunnerRegistry } from "@/presence/runners.ts";
import { PresenceStore } from "@/presence/store.ts";
import {
  LEASE_MS,
  readRecord,
  STALE_MS,
  type PresenceEvent,
  type PresenceInput,
  type PresenceRecord,
} from "@/presence/types.ts";

const input = (over: Partial<PresenceInput> = {}): PresenceInput => ({
  task: "acme/app#1",
  session: "s1",
  harness: "codex",
  activity: "claimed",
  ...over,
});

describe("PresenceStore", () => {
  test("one holder per task; the holder renews, others are refused", () => {
    let clock = 0;
    const store = new PresenceStore(() => clock);
    expect(store.put("ada", input()).ok).toBe(true);
    clock = 1000;
    const renewed = store.put("ada", input({ activity: "coding" }));
    expect(renewed).toMatchObject({ ok: true, record: { claimedAt: 0, seenAt: 1000, activity: "coding" } });
    expect(store.put("bob", input())).toMatchObject({ ok: false, holder: { login: "ada" } });
    expect(store.put("ada", input({ session: "s2" })).ok).toBe(false);
  });
  test("a lapsed lease frees the task", () => {
    let clock = 0;
    const store = new PresenceStore(() => clock);
    store.put("ada", input());
    clock = LEASE_MS + 1;
    expect(store.expire()).toEqual(["acme/app#1"]);
    expect(store.put("bob", input()).ok).toBe(true);
  });
  test("only the holder's login releases", () => {
    const store = new PresenceStore();
    store.put("ada", input());
    expect(store.release("bob", "acme/app#1")).toBe("forbidden");
    expect(store.release("ada", "acme/app#1")).toBe("released");
    expect(store.release("ada", "acme/app#1")).toBe("not-held");
  });
});

describe("the old phase shape", () => {
  test("a saved record with phase loads as activity", () => {
    const store = new PresenceStore(() => 0);
    const { activity: _, ...old } = input();
    const saved = { ...old, login: "ada", claimedAt: 0, seenAt: 0, expiresAt: LEASE_MS, phase: "coding" };
    store.load([saved as unknown as PresenceRecord]);
    const [record] = store.list();
    expect(record).toMatchObject({ activity: "coding" });
    expect(record).not.toHaveProperty("phase");
    expect(readRecord(record!)).toEqual(record);
  });
  test("a claim body with phase still reports activity", () => {
    const parsed = parseInput("acme/app#1", { session: "s", harness: "h", phase: "coding" });
    expect(parsed.activity).toBe("coding");
  });
});

describe("parseInput", () => {
  test("normalizes and trims the note to one line", () => {
    const parsed = parseInput("Acme/App#1", { session: "s", harness: "human", note: "a\n  b ".padEnd(500, "x") });
    expect(parsed.task).toBe("acme/app#1");
    expect(parsed.activity).toBe("claimed");
    expect(parsed.note?.length).toBe(200);
    expect(parsed.note).not.toContain("\n");
  });
  test("keeps the machine and a claude.ai session link", () => {
    const url = "https://claude.ai/code/session_01TestAaaaaaaaaaaaaaaaaaa";
    const parsed = parseInput("acme/app#1", { session: "s", harness: "h", machine: "box", url });
    expect(parsed).toMatchObject({ machine: "box", url });
    expect(parseInput("acme/app#1", { session: "s", harness: "h", url: "" }).url).toBeUndefined();
  });
  test("keeps a Console link to a cloud session", () => {
    // The link the cloud runner records must pass, or every cloud Start fails after the session is created.
    const url = sessionUrl("sesn_01MaGxwsWsYmFcZGotn4MnuR");
    expect(parseInput("acme/app#1", { session: "s", harness: "h", url }).url).toBe(url);
  });
  test.each([
    [{ harness: "h" }, "session"],
    [{ session: "s", harness: "h", activity: "done" }, "activity"],
    [{ session: "s; rm", harness: "h" }, "session"],
    [{ session: "s", harness: "h", note: 3 }, "note"],
    [{ session: "s", harness: "h", url: "https://example.com/code/session_01Abc" }, "url"],
    [{ session: "s", harness: "h", url: "https://claude.ai/code/session_01Abc?x=1" }, "url"],
    [{ session: "s", harness: "h", url: "javascript:alert(1)" }, "url"],
    [
      { session: "s", harness: "h", url: "https://platform.claude.com.evil/workspaces/d/agents/sessions/sesn_01A" },
      "url",
    ],
    [
      { session: "s", harness: "h", url: "https://platform.claude.com/workspaces/d/agents/sessions/sesn_01A?x=1" },
      "url",
    ],
    [{ session: "s", harness: "h", url: 7 }, "url"],
  ])("refuses %p", (body, message) => {
    expect(() => parseInput("acme/app#1", body)).toThrow(InputError);
    expect(() => parseInput("acme/app#1", body)).toThrow(message);
  });
});

describe("handlePresence", () => {
  const setup = () => {
    const events: PresenceEvent[] = [];
    const deps: RouterDeps = {
      store: new PresenceStore(),
      runners: new RunnerRegistry(),
      verify: async (token) => ({ "t-ada": "ada", "t-bob": "bob" })[token],
      broadcast: (event) => events.push(event),
    };
    const call = (method: string, path: string, token?: string, body?: unknown) =>
      handlePresence(
        new Request(`http://p${path}`, {
          method,
          headers: token ? { authorization: `Bearer ${token}` } : {},
          body: body ? JSON.stringify(body) : undefined,
        }),
        deps,
      );
    return { events, call };
  };
  test("refuses a missing or unknown token", async () => {
    const { call } = setup();
    expect((await call("GET", "/v1/presence")).status).toBe(401);
    expect((await call("GET", "/v1/presence", "nope")).status).toBe(401);
    expect((await call("GET", "/healthz")).status).toBe(200);
  });
  test("claims, conflicts, lists, and releases, broadcasting each change", async () => {
    const { call, events } = setup();
    const body = { session: "s", harness: "codex", agent: "codex" };
    expect((await call("PUT", "/v1/presence/Acme/app/1", "t-ada", body)).status).toBe(200);
    const conflict = await call("PUT", "/v1/presence/acme/app/1", "t-bob", body);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ holder: { login: "ada" } });
    expect(await (await call("GET", "/v1/presence", "t-bob")).json()).toHaveLength(1);
    expect((await call("DELETE", "/v1/presence/acme/app/1", "t-bob")).status).toBe(403);
    expect((await call("DELETE", "/v1/presence/acme/app/1", "t-ada")).status).toBe(204);
    expect(events.map((event) => event.type)).toEqual(["put", "release"]);
    expect((await call("PUT", "/v1/presence/acme/app/1", "t-ada", { harness: "x" })).status).toBe(400);
  });
});

describe("githubVerifier", () => {
  test("accepts org members, refuses others, and caches by token hash", async () => {
    let calls = 0;
    const fetcher = async (url: string, init: RequestInit) => {
      calls++;
      const token = String((init.headers as Record<string, string>).authorization).split(" ")[1];
      if (url.endsWith("/user")) return Response.json({ login: token === "m" ? "ada" : "eve" });
      return new Response(null, { status: url.endsWith("/members/ada") ? 204 : 404 });
    };
    const verify = githubVerifier("acme", fetcher);
    expect(await verify("m")).toBe("ada");
    expect(await verify("m")).toBe("ada");
    expect(calls).toBe(2);
    expect(await verify("x")).toBeUndefined();
  });
});

describe("PresenceMirror", () => {
  test("folds events and marks late heartbeats stale", () => {
    const mirror = new PresenceMirror();
    const record = { ...input(), login: "ada", claimedAt: 0, seenAt: 0, expiresAt: LEASE_MS };
    mirror.apply({ type: "snapshot", records: [record] });
    expect(mirror.holders(1000).get("acme/app#1")?.stale).toBe(false);
    expect(mirror.holders(STALE_MS + 1).get("acme/app#1")?.stale).toBe(true);
    mirror.apply({ type: "release", task: "acme/app#1" });
    expect(mirror.holders(0).size).toBe(0);
  });
});

test("a heartbeat without a note keeps the last note", () => {
  const store = new PresenceStore();
  store.put("ada", input({ note: "bisecting" }));
  const beat = store.put("ada", input());
  expect(beat).toMatchObject({ ok: true, record: { note: "bisecting" } });
});
