import { afterEach, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import type { Fetch } from "@/core/fetch.ts";
import { readFactory } from "@/github/factory-read.ts";
import { hostedBoard, repositoryReader } from "@/hosted/board.ts";
import { cloudActions } from "@/hosted/start-actions.ts";
import type { PresenceClient } from "@/presence/client.ts";
import { PAGE } from "@/web/assets.ts";
import { boardPage } from "./fixtures/board-page.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const HOST = { id: "h1", login: "ada", machine: "box", harnesses: ["claude-code", "codex"], runs: ["claude-code"] };
const ASK = { runner: "h1", task: "acme/app#1", harness: "claude-code" };
afterEach(() => {
  mock.restore();
  setSystemTime();
});

let orgs = 0;

/** world is a hosted board's host terms and Start over a real PresenceObject, and a repository with a factory. */
function world(switchedOn = true) {
  spyOn(console, "warn").mockImplementation(() => {});
  const repo = { factory: "F1" };
  const calls: string[] = [];
  const files: Record<string, string> = {
    "/contents/workers/boss/worker.md": "---\nworkerRole: foreman\n---\nRoute.\n",
    "/contents/workers/coder/worker.md": "---\nworkerRole: implement\nmodel: claude-opus-5-5\n---\nWrite.\n",
  };
  const yaml = () =>
    `schemaVersion: "0.2.0"\nname: ${repo.factory}\nrepositories:\n  - {owner: acme, name: app}\n` +
    "workerDefaults:\n  model: claude-sonnet-5-5\n";
  const fetcher = (async (url: string) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === "/user") return Response.json({ login: "ada", id: 42 });
    if (!path.startsWith("/repos/acme/app")) return new Response("sources:\n  - project: 1\n");
    const rest = path.slice("/repos/acme/app".length);
    if (rest === "") return Response.json({ id: 101, full_name: "acme/app", default_branch: "main" });
    if (rest === "/contents/factory.yaml" && !new URL(url).search) return Response.json({});
    if (rest === "/commits/heads/main")
      return Response.json({ sha: (repo.factory === "F2" ? "b" : "a").repeat(40), commit: { tree: { sha: "t" } } });
    if (rest === "/git/trees/t") {
      const paths = ["factory.yaml", "workers/boss/worker.md", "workers/coder/worker.md"];
      return Response.json({ truncated: false, tree: paths.map((p) => ({ path: p, type: "blob", size: 80 })) });
    }
    return new Response(rest === "/contents/factory.yaml" ? yaml() : files[rest]);
  }) as Fetch;
  spyOn(globalThis, "fetch").mockImplementation(fetcher as typeof fetch);
  const sql = memorySql();
  const values = new Map<string, unknown>();
  const kv = { get: (k: string) => values.get(k), put: (k: string, v: unknown) => void values.set(k, v) };
  const storage = { sql, transactionSync: sql.transactionSync, kv, setAlarm() {}, deleteAlarm() {} };
  const state = { storage, getWebSockets: () => [], acceptWebSocket() {} } as unknown as DurableObjectState;
  const presence = {
    runners: async () => [{ ...HOST, roles: true }],
    put: async (input: unknown) => input,
    release: async () => {},
  } as unknown as PresenceClient;
  const read = repositoryReader("gh", fetcher);
  const actions = cloudActions(
    {
      org: `host-terms-${++orgs}`,
      session: { login: "ada", userId: 42, csrf: "c", accessToken: `gh-terms${orgs}` },
      presence: new PresenceObject(state, { SESSION_SECRET: "ef".repeat(32) }),
      fetch: fetcher,
      factory: switchedOn,
      held: true,
      readFactory: (name: string) => readFactory(name, "gh", fetcher),
      readRepositoryId: read,
    } as unknown as Parameters<typeof cloudActions>[0],
    presence,
  );
  const has = (table: string) => sql.exec(`SELECT 1 FROM sqlite_master WHERE name = '${table}'`).toArray().length > 0;
  const where = (table: string) => (table === "delegations" ? " WHERE id != 'dlg_seeded'" : "");
  const count = (table: string) =>
    has(table) ? sql.exec(`SELECT * FROM ${table}${where(table)}`).toArray().length : 0;
  return { actions, repo, calls, count };
}

test("a host Start shows the factory, definition, model, expiry and runs, and grants nothing", async () => {
  const w = world();
  const shown = await w.actions.terms!(ASK);
  expect(shown.terms?.factory).toMatchObject({ name: "F1", specVersion: "0.2.0" });
  expect(shown.terms?.definitionHash).toMatch(/^[0-9a-f]{64}$/);
  expect(shown.terms?.model.value.chosen).toBe("claude-sonnet-5-5");
  expect(shown.terms?.maxWriteRuns.value).toBeGreaterThan(0);
  expect((await w.actions.terms!({ ...ASK, role: "coder" })).terms?.model.value.chosen).toBe("claude-opus-5-5");
  expect([w.count("delegations"), w.count("sessions")]).toEqual([0, 0]);
});

test("with the factory off, the terms still carry the definition hash", async () => {
  const shown = await world(false).actions.terms!(ASK);
  expect(shown.terms?.definitionHash).toMatch(/^[0-9a-f]{64}$/);
  expect(shown.terms?.factory).toBeUndefined();
});

test("a host or role that can't start says why, and records nothing", async () => {
  const w = world();
  expect((await w.actions.terms!({ ...ASK, harness: "codex" })).fix).toContain("no terms");
  expect((await w.actions.terms!({ ...ASK, role: "nobody" })).fix).toContain("declares no role nobody");
  expect((await w.actions.terms!({ ...ASK, role: "boss" })).fix).toContain("foreman");
  // A refused factory is recorded when a Start is refused, never for a look.
  const broken = world();
  broken.repo.factory = "[";
  expect((await broken.actions.terms!({ ...ASK, role: "coder" })).fix).toContain("factory");
  expect(broken.count("events")).toBe(0);
});

test("a host Start grants only the terms shown, and a factory that changed gives new terms", async () => {
  const w = world();
  await expect(w.actions.start(ASK)).rejects.toThrow("read the terms first");
  const { termsHash } = await w.actions.terms!(ASK);
  w.repo.factory = "F2";
  // Past the time a factory read is reused for.
  setSystemTime(new Date(Date.now() + 61_000));
  expect(await w.actions.start({ ...ASK, termsHash: termsHash! })).toMatchObject({
    changed: ["terms"],
    terms: { factory: { name: "F2" } },
  });
  expect([w.count("delegations"), w.count("sessions")]).toEqual([0, 0]);
  const next = await w.actions.terms!(ASK);
  // No host socket is open, so the Start fails when it sends the run, after its grant.
  await expect(w.actions.start({ ...ASK, termsHash: next.termsHash! })).rejects.toThrow();
  expect(w.count("sessions")).toBe(1);
});

test("a host card's line is its subscription and what will be granted, in the cloud's words", () => {
  const source = /\/\/ startTermsStart\n([\s\S]*?)\/\/ startTermsEnd/.exec(PAGE.replaceAll("\r\n", "\n"))![1];
  const hostLine = new Function(`${source}; return hostLine;`)() as (s: object, role: string, now: number) => string;
  const terms = {
    expiresAt: { value: 86_400_000 },
    maxWriteRuns: { value: 3 },
    model: { value: { chosen: "claude-opus-5-5" } },
    factory: { name: "wboard", specVersion: "0.2.0", ignored: [] },
    definitionHash: "d6fa5d0000",
  };
  expect(hostLine({ terms, labels: {} }, "coder", 0)).toBe(
    "Runs headless on your own subscription: a self-delegation at $0, recorded · role coder · " +
      "model claude-opus-5-5 · expires in 24h · 3 write runs · factory wboard (spec 0.2.0) · definition d6fa5d…",
  );
  expect(hostLine({ fix: "no" }, "", 0)).toBe("Cannot start: no");
});

test("only host cards in view look up their terms", async () => {
  const page = boardPage(async () => Response.json({ roles: [] }), 2, 15_000, "m1|claude-code");
  page.draw([1, 2, 3, 4, 5, 6].map((n) => `acme/app#${n}`));
  await page.settle();
  expect(page.asked.filter((url) => url === "api/start-terms")).toHaveLength(2);
});

test("the hosted board holds a host Start to the terms its card showed", async () => {
  const presence = { fetch: async () => Response.json([HOST]) };
  const session = { login: "ada", userId: 42, csrf: "c", accessToken: "gh-board" };
  const fetch = async () => new Response("sources:\n  - project: 1\n");
  const deps = { org: "host-terms-board", session, presence, board: presence, fetch };
  const { actions } = hostedBoard(deps as unknown as Parameters<typeof hostedBoard>[0]);
  await expect(actions!.start(ASK)).rejects.toThrow("read the terms first");
});
