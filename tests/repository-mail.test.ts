import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import type { MessageRecord } from "@/core/message.ts";
import type { RunRecord } from "@/core/run.ts";
import { PresenceStore } from "@/presence/store.ts";
import { stampOwners } from "@/worker/message-owners.ts";
import type { RepoId } from "@/core/scm/types.ts";
import { SESSION_HEADER } from "@/presence/messages.ts";
import { LEASE_MS, type PresenceRecord } from "@/presence/types.ts";
import { type HubHost, PresenceHub } from "@/worker/hub.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { ORG_HEADER } from "@/worker/route.ts";
import { createRepositoryTables } from "@/worker/repository-tables.ts";
import { createRunTables, saveRun } from "@/worker/run-tables.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { session } from "./fixtures/run-world.ts";

const ONE = "repo_00000000-0000-4000-8000-000000000001" as RepoId;
const TWO = "repo_00000000-0000-4000-8000-000000000002" as RepoId;
const APP = "acme/app#7";
const WEB = "acme/web#7";
afterEach(() => mock.restore());

/** world is a real PresenceObject whose runs have registry rows: repository ONE was acme/app, and is now acme/web. */
function world() {
  spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    return path === "/user" ? Response.json({ login: "ada", id: 42 }) : new Response(null, { status: 204 });
  }) as typeof fetch);
  const sql = memorySql();
  createRunTables(sql);
  createRepositoryTables(sql);
  const values = new Map<string, unknown>();
  const kv = { get: (k: string) => values.get(k), put: (k: string, v: unknown) => void values.set(k, v) };
  const storage = { sql, transactionSync: sql.transactionSync, kv, setAlarm() {}, deleteAlarm() {} };
  const sockets: unknown[] = [];
  const state = { storage, getWebSockets: () => sockets } as unknown as DurableObjectState;
  const object = new PresenceObject(state, { SESSION_SECRET: "ef".repeat(32) });
  const call = async (method: string, path: string, body?: unknown, as?: string) => {
    const headers = { [ORG_HEADER]: "acme", authorization: "Bearer gh", ...(as && { [SESSION_HEADER]: as }) };
    const url = `https://presence.internal${path}`;
    const response = await object.fetch(
      new Request(url, { method, headers, body: body ? JSON.stringify(body) : undefined }),
    );
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : undefined) as never };
  };
  const run = (id: string, task: string, repo: RepoId, over: Partial<RunRecord> = {}) => {
    const record = session({ id, intentKey: id, task, pilot: "ada", userId: 42, state: "running", ...over });
    saveRun(sql, record, true, repo);
  };
  const claim = (id: string, task: string, extra: object = {}) => {
    const [name, n] = task.split("#");
    return call("PUT", `/v1/presence/${name}/${n}`, { session: id, harness: "claude-code", ...extra });
  };
  const release = (task: string, session?: string) =>
    call("DELETE", `/v1/presence/${task.replace("#", "/")}${session ? `?${new URLSearchParams({ session })}` : ""}`);
  const send = (to: string, key: string, extra: object = {}) =>
    call("POST", "/v1/messages", {
      to: { kind: "task", id: to },
      kind: "note",
      body: key,
      idempotencyKey: key,
      ...extra,
    });
  const bodies = async (as: string) => {
    const got = await call("POST", "/v1/messages/read", undefined, as);
    return (got.body as MessageRecord[]).map((m) => m.body);
  };
  const pushed = async (id: string, task: string) => {
    const path = `/internal/messages/?to=session:${id}&to=${encodeURIComponent(`task:${task}`)}`;
    return ((await call("GET", path)).body as MessageRecord[]).map((m) => m.body);
  };
  const leases = async () =>
    ((await call("GET", "/v1/presence")).body as unknown as { session: string }[]).map((r) => r.session);
  const records = async () => (await call("GET", "/v1/presence")).body as unknown as PresenceRecord[];
  return { call, run, claim, release, send, bodies, pushed, leases, records, sockets, sql, values };
}

describe("mail to a work item follows its repository (#250)", () => {
  test("sent under the old name, it is read under the new one and by nobody else", async () => {
    const w = world();
    w.run("ws_old", APP, ONE);
    await w.claim("ws_old", APP);
    const sent = (await w.send(APP, "hello", { toRepo: TWO })).body as MessageRecord;
    expect(sent.toRepo).toBe(ONE);
    await w.release(APP);
    w.run("ws_new", WEB, ONE);
    await w.claim("ws_new", WEB);
    w.run("ws_other", APP, TWO);
    await w.claim("ws_other", APP);
    expect(await w.bodies("ws_new")).toEqual(["hello"]);
    expect(await w.pushed("ws_new", WEB)).toEqual(["hello"]);
    expect(await w.bodies("ws_other")).toEqual([]);
    expect(await w.pushed("ws_other", APP)).toEqual([]);
    const ack = (as: string) => w.call("POST", `/v1/messages/${sent.id}/ack`, {}, as);
    expect((await ack("ws_other")).status).toBe(404);
    expect((await ack("ws_new")).status).toBe(200);
  });

  test("its owners are the holders of its repository, not of the name", async () => {
    const w = world();
    w.run("ws_old", APP, ONE);
    await w.claim("ws_old", APP);
    const sent = (await w.send(APP, "hello")).body as MessageRecord;
    expect(sent.owners?.to).toHaveLength(1);
  });

  test("with no repository on either side, only the very name matches, as before", async () => {
    const w = world();
    await w.claim("hand", APP);
    const sent = (await w.send(APP, "plain")).body as MessageRecord;
    expect(sent.toRepo).toBeUndefined();
    expect(await w.bodies("hand")).toEqual(["plain"]);
    await w.release(APP);
    w.run("ws_new", WEB, ONE);
    await w.claim("ws_new", WEB);
    expect(await w.bodies("ws_new")).toEqual([]);
  });
});

describe("leases follow the repository (#250)", () => {
  test("one repository's item cannot be held under two names, and another's under an old name is free", async () => {
    const w = world();
    w.run("ws_old", APP, ONE);
    w.run("ws_new", WEB, ONE);
    w.run("ws_other", APP, TWO);
    expect((await w.claim("ws_old", APP)).status).toBe(200);
    expect((await w.claim("ws_new", WEB)).status).toBe(409);
    // A repeat without the registry's help keeps the repository it was claimed with.
    expect((await w.claim("ws_old", APP)).status).toBe(200);
    expect((await w.claim("ws_other", APP)).status).toBe(200);
    expect(await w.leases()).toEqual(["ws_old", "ws_other"]);
  });

  test("a claim takes its repository only from a live run of that login on that item", async () => {
    const w = world();
    w.run("ws_old", APP, ONE);
    w.run("ws_new", WEB, ONE);
    expect((await w.claim("ws_old", "acme/app#8", { repo: ONE })).status).toBe(200);
    expect((await w.claim("hand", WEB, { repo: ONE })).status).toBe(200);
    expect((await w.claim("ws_new", WEB)).status).toBe(409);
    await w.release(WEB);
    await w.release("acme/app#8");
    expect((await w.claim("ws_old", APP)).status).toBe(200);
  });

  test("a shared name is released by the run that is named, or not at all", async () => {
    const w = world();
    w.run("ws_old", APP, ONE);
    await w.claim("ws_old", APP);
    w.run("ws_other", APP, TWO);
    await w.claim("ws_other", APP);
    const states = () =>
      w.sql
        .exec("SELECT state FROM sessions ORDER BY id")
        .toArray()
        .map((r) => r.state);
    for (const session of [undefined, "ws_gone"]) {
      const refused = await w.release(APP, session);
      expect(refused.status).toBe(409);
      expect(JSON.stringify(refused.body)).toContain("(ws_old, ws_other)");
    }
    expect([await w.leases(), states()]).toEqual([
      ["ws_old", "ws_other"],
      ["running", "running"],
    ]);
    expect((await w.release(APP, "ws_old")).status).toBe(204);
    expect([await w.leases(), states()]).toEqual([["ws_other"], ["completed", "running"]]);
  });

  test("a lone lease of a known repository is not released for another run's name", async () => {
    const w = world();
    w.run("ws_old", APP, ONE);
    await w.claim("ws_old", APP);
    expect((await w.release(APP, "ws_gone")).status).toBe(409);
    expect((await w.release(APP)).status).toBe(204);
    await w.claim("hand", WEB);
    expect((await w.release(WEB, "another-terminal")).status).toBe(204);
  });
});

describe("a shared name in the hub (#250)", () => {
  function hub() {
    const sent: { type: string; record?: { session: string } }[] = [];
    const ended: [string, string, string | undefined][] = [];
    let saved: PresenceRecord[] = [];
    let now = 1000;
    const watcher = { send: (text: string) => sent.push(JSON.parse(text)), tag: () => ({ kind: "watch" }) };
    const host = {
      sockets: () => [watcher],
      load: () => saved,
      save: (records: PresenceRecord[]) => (saved = records),
      wakeAt: () => {},
      ended: (task: string, by: string, run?: string) => ended.push([task, by, run]),
      repoOf: (id: string) => ({ ws_old: ONE, ws_other: TWO })[id],
    } as unknown as HubHost;
    const make = () =>
      new PresenceHub(
        host,
        async () => "ada",
        () => now,
      );
    const claim = (h: PresenceHub, id: string) => {
      const body = JSON.stringify({ session: id, harness: "claude-code" });
      return h.fetch(new Request("https://p/v1/presence/acme/app/7", { method: "PUT", headers: AUTH, body }));
    };
    return { sent, ended, claim, make, pass: (ms: number) => (now += ms), saved: () => saved };
  }
  const AUTH = { authorization: "Bearer gh" };

  test("both leases survive a restart, and releasing one leaves watchers the other", async () => {
    const w = hub();
    const first = w.make();
    await w.claim(first, "ws_old");
    w.pass(5);
    await w.claim(first, "ws_other");
    const again = w.make();
    expect(again.held().map((r) => r.session)).toEqual(["ws_old", "ws_other"]);
    expect(again.releaseHeld(APP, "ws_old")).toBe(true);
    expect(w.saved().map((r) => r.session)).toEqual(["ws_other"]);
    expect(w.sent.slice(-2).map((e) => [e.type, e.record?.session])).toEqual([
      ["release", undefined],
      ["put", "ws_other"],
    ]);
    w.pass(LEASE_MS);
    again.alarm();
    expect(w.ended.at(-1)).toEqual([APP, "lease-expiry", "ws_other"]);
  });

  test("a lapse with no repository ends the item's runs, as before", async () => {
    const w = hub();
    const h = w.make();
    await w.claim(h, "hand");
    w.pass(LEASE_MS);
    h.alarm();
    expect(w.ended).toEqual([[APP, "lease-expiry", undefined]]);
  });
});

describe("who a repository's mail and leases belong to (#250)", () => {
  test("one repository's two items are two, and a renewal under the new name leaves one lease", () => {
    const store = new PresenceStore(() => 1000);
    const input = { task: APP, session: "ws", harness: "claude-code", activity: "coding" as const };
    store.put("ada", input, undefined, ONE);
    expect(store.put("ada", input).ok && store.list()[0]?.repo).toBe(ONE);
    expect(store.put("bob", { ...input, task: "acme/app#8", session: "b" }, undefined, ONE).ok).toBe(true);
    store.put("ada", { ...input, task: WEB }, undefined, ONE);
    expect(store.list().map((r) => r.task)).toEqual(["acme/app#8", WEB]);
  });

  test("a release by name sends watchers the lease another repository still holds under it", async () => {
    const w = world();
    w.run("ws_old", APP, ONE);
    w.run("ws_other", APP, TWO);
    const sent: { type: string; record?: { session: string } }[] = [];
    w.sockets.push({
      send: (text: string) => sent.push(JSON.parse(text)),
      deserializeAttachment: () => ({ kind: "watch" }),
    });
    await w.claim("ws_old", APP);
    await w.claim("ws_other", APP);
    await w.release(APP, "ws_other");
    expect(sent.slice(-2).map((e) => [e.type, e.record?.session])).toEqual([
      ["release", undefined],
      ["put", "ws_old"],
    ]);
  });

  test("only a live run of that login on that item gives a claim its repository", async () => {
    const w = world();
    w.run("ws_item", APP, ONE);
    w.run("ws_done", WEB, ONE, { state: "completed" });
    w.run("ws_bob", "acme/app#9", ONE, { pilot: "bob" });
    await w.claim("ws_item", "acme/app#8");
    await w.claim("ws_done", WEB);
    await w.claim("ws_bob", "acme/app#9");
    expect((await w.records()).map((r) => r.repo)).toEqual([undefined, undefined, undefined]);
  });

  test("a name two repositories hold stamps nothing, and a run's own repository still keeps the other's mail", async () => {
    const w = world();
    w.run("ws_old", APP, ONE);
    await w.claim("ws_old", APP);
    await w.send(APP, "for one");
    w.run("ws_other", APP, TWO);
    await w.claim("ws_other", APP);
    expect(((await w.send(APP, "for either")).body as MessageRecord).toRepo).toBeUndefined();
    expect(await w.pushed("ws_other", APP)).toEqual(["for either"]);
  });

  test("every run of the repository owns the mail, whatever name it started under", async () => {
    const w = world();
    w.run("ws_old", APP, ONE);
    await w.claim("ws_old", APP);
    const bob = "prof_00000000-0000-4000-8000-000000000007";
    w.values.set("github-profile:7", bob);
    w.values.set(`profile:${bob}`, {});
    w.run("ws_bob", WEB, ONE, { pilot: "bob", userId: 7 });
    const sent = (await w.send(APP, "hello")).body as MessageRecord;
    expect(sent.owners?.to).toHaveLength(2);
    const lease = { task: WEB, repo: ONE, session: "s", login: "eve", profile: "prof_eve" };
    const registry = { held: [lease, { ...lease, task: APP, repo: TWO, profile: "prof_no" }], live: [] };
    const profiles = { account: () => undefined, login: () => undefined };
    const to = { kind: "task" as const, id: APP, repo: ONE };
    expect(stampOwners("prof_me", to, registry as never, profiles as never).to).toEqual(["prof_eve"]);
  });

  test("the internal route takes no repository from a draft", async () => {
    const w = world();
    const draft = { from: { kind: "session", id: "a" }, to: { kind: "task", id: APP }, kind: "note", body: "b" };
    const got = await w.call("POST", "/internal/messages/", { ...draft, idempotencyKey: "k", toRepo: ONE });
    expect((got.body as MessageRecord).toRepo).toBeUndefined();
  });
});
