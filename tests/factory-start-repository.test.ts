import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import type { Fetch } from "@/core/fetch.ts";
import { readFactory } from "@/github/factory-read.ts";
import { repositoryReader } from "@/hosted/board.ts";
import { cloudActions } from "@/hosted/start-actions.ts";
import type { PresenceClient } from "@/presence/client.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const MODEL = "claude-sonnet-5-5";
const HOST = { id: "h1", login: "ada", machine: "box", harnesses: ["claude-code"], runs: ["claude-code"] };
afterEach(() => mock.restore());

/** Repo is what the fake GitHub holds under acme/app, which a test changes to reuse the name. */
interface Repo {
  id: number;
  /** version is the factory's schemaVersion, or undefined for a repository with no factory. */
  version?: string;
}

const factory = ({ id, version }: Repo) =>
  `schemaVersion: "${version}"\nname: F${id}\nrepositories:\n` +
  `  - {owner: acme, name: app${version === "0.2.0" ? "" : `, id: "${id}"`}}\n` +
  `workerDefaults:\n  model: ${MODEL}\n`;

let orgs = 0;

/** world is a board's host and cloud Start over a real PresenceObject and the real GitHub readers. */
function world(version: string | undefined, switchedOn = true) {
  spyOn(console, "warn").mockImplementation(() => {});
  const holds: Repo = { id: 101, version };
  const github = { unread: false, onCommit: () => {} };
  const calls: string[] = [];
  const sql = memorySql();
  const values = new Map<string, unknown>();
  const kv = { get: (k: string) => values.get(k), put: (k: string, v: unknown) => void values.set(k, v) };
  const storage = { sql, transactionSync: sql.transactionSync, kv, setAlarm() {}, deleteAlarm() {} };
  const state = { storage, getWebSockets: () => [], acceptWebSocket() {} } as unknown as DurableObjectState;
  const fetcher = (async (url: string) => {
    const path = new URL(url).pathname;
    if (path === "/user") return Response.json({ login: "ada", id: 42 });
    if (!path.startsWith("/repos/acme/app")) return new Response("sources:\n  - project: 1\n");
    const rest = path.slice("/repos/acme/app".length);
    calls.push(rest);
    const now = { ...holds };
    if (rest === "") return Response.json({ id: now.id, full_name: "acme/app", default_branch: "main" });
    if (rest === "/contents/factory.yaml" && !new URL(url).search)
      return now.version ? Response.json({}) : new Response("", { status: 404 });
    if (rest === "/commits/heads/main") {
      github.onCommit();
      return Response.json({ sha: `${holds.id}`.repeat(8), commit: { tree: { sha: "t" } } });
    }
    if (rest === "/git/trees/t")
      return Response.json({
        truncated: false,
        tree: ["factory.yaml", "workers/boss/worker.md"].map((p) => ({ path: p, type: "blob", size: 40 })),
      });
    if (rest === "/contents/factory.yaml") return new Response(factory(now));
    return new Response("---\nworkerRole: foreman\n---\nRoute.\n");
  }) as Fetch;
  spyOn(globalThis, "fetch").mockImplementation(fetcher as typeof fetch);
  const leases: unknown[] = [];
  const presence = {
    runners: async () => [HOST],
    put: async (input: unknown) => (leases.push(input), input),
    release: async () => {},
  } as unknown as PresenceClient;
  const read = repositoryReader("gh", fetcher);
  const adapter = new FakeAdapter();
  const { start } = cloudActions(
    {
      org: `factory-start-${++orgs}`,
      session: { login: "ada", userId: 42, csrf: "c", accessToken: `gh${orgs}`, expiresAt: Date.now() + 60_000 },
      presence: new PresenceObject(state, { SESSION_SECRET: "ef".repeat(32) }),
      fetch: fetcher,
      factory: switchedOn,
      readFactory: (repo: string) => readFactory(repo, "gh", fetcher),
      readRepositoryId: async (task: string) =>
        github.unread ? { ok: false, reason: "read_failed", why: "HTTP 500" } : read(task),
      cloud: { adapter, models: async () => ({ models: [{ id: MODEL, name: "Sonnet" }] }) },
    } as unknown as Parameters<typeof cloudActions>[0],
    presence,
  );
  /** granted are the factory names of the delegations, oldest first. */
  const granted = () =>
    sql
      .exec("SELECT detail FROM delegations WHERE id != 'dlg_seeded' ORDER BY rowid")
      .toArray()
      .map((row) => /"name":"(F\d+)"/.exec(String((row as { detail: unknown }).detail))?.[1] ?? "none");
  const made = () => sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'sessions'").toArray().length > 0;
  const runs = () => (made() ? sql.exec("SELECT id FROM sessions").toArray().length : 0);
  return { start, holds, github, calls, granted, runs, leases, adapter };
}

type World = ReturnType<typeof world>;

const RUNNERS = {
  cloud: (w: World, task: string) => w.start({ runner: "cloud", task, harness: MODEL }),
  // No host socket is open, so a host Start fails when it sends the run, after its grant and reservation.
  host: (w: World, task: string) =>
    w.start({ runner: "h1", task, harness: "claude-code" }).catch((error: unknown) => {
      if (w.runs() === 0 || /try again/.test(String(error))) throw error;
    }),
};

/** reused starts once, which caches the factory, then gives the name to another repository. */
async function reused(w: World, run: (w: World, task: string) => Promise<unknown>, version: string | undefined) {
  await run(w, "acme/app#1");
  Object.assign(w.holds, { id: 999, version: version ?? "0.2.0" });
  await run(w, "acme/app#2");
}

const REFS = "0.2.0+wboard.1";

for (const [where, run] of Object.entries(RUNNERS)) {
  describe(`a ${where} Start and its factory's repository (#250)`, () => {
    test.each(["0.2.0", REFS])("a %s factory cached from the name's last holder is read again", async (version) => {
      const w = world(version);
      await reused(w, run, version);
      expect(w.granted()).toEqual(["F101", "F999"]);
    });

    test("a cached absence of a factory is read again too", async () => {
      const w = world(undefined);
      await reused(w, run, undefined);
      expect(w.granted()).toEqual(["none", "F999"]);
    });

    test("a name that moves while the factory is read gives the files of the repository the Start reads", async () => {
      const w = world("0.2.0");
      w.github.onCommit = () => void (w.holds.id = 999);
      await run(w, "acme/app#1");
      expect(w.granted()).toEqual(["F999"]);
    });

    test.each(["0.2.0", REFS])("a name that keeps moving refuses a %s Start and leaves nothing", async (version) => {
      const w = world(version);
      w.github.onCommit = () => void (w.holds.id = w.holds.id === 101 ? 999 : 101);
      await expect(run(w, "acme/app#1")).rejects.toThrow("try again");
      expect([w.granted(), w.runs(), w.leases, w.adapter.sessions.size]).toEqual([[], 0, [], 0]);
    });

    test("when the Start cannot read its repository, the new version refuses and 0.2.0 goes on", async () => {
      const refs = world(REFS);
      refs.github.unread = true;
      await expect(run(refs, "acme/app#1")).rejects.toThrow("try again");
      expect([refs.granted(), refs.runs(), refs.leases]).toEqual([[], 0, []]);
      const old = world("0.2.0");
      old.github.unread = true;
      await run(old, "acme/app#1");
      expect(old.granted()).toEqual(["F101"]);
    });

    test("one repository read for the factory and one for the Start, and none of the factory's when off", async () => {
      const on = world(REFS);
      await run(on, "acme/app#1");
      expect(on.calls.filter((call) => call === "")).toHaveLength(2);
      const off = world(REFS, false);
      await run(off, "acme/app#1");
      expect(off.calls).toEqual([""]);
    });
  });
}
