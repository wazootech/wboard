import { expect, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { cloudActions } from "@/hosted/start-actions.ts";
import type { PresenceClient } from "@/presence/client.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const HOST = { id: "h1", login: "ada", machine: "box", harnesses: ["claude-code"], runs: ["claude-code"] };

/** world is the board's host Start over a real PresenceObject, with GitHub naming repository 7 as `name` says. */
function world(org: string) {
  const github = { name: "acme/app" };
  const sql = memorySql();
  const values = new Map<string, unknown>();
  const kv = { get: (k: string) => values.get(k), put: (k: string, v: unknown) => void values.set(k, v) };
  const storage = { sql, transactionSync: sql.transactionSync, kv, setAlarm() {}, deleteAlarm() {} };
  const state = { storage, getWebSockets: () => [] } as unknown as DurableObjectState;
  const presence = {
    runners: async () => [HOST],
    put: async (input: unknown) => input,
    release: async () => {},
  } as unknown as PresenceClient;
  const { start } = cloudActions(
    {
      // An org of its own: wboard.yml is cached by org name across test files.
      org,
      session: { login: "ada", userId: 42, csrf: "c", accessToken: "gh", expiresAt: Date.now() + 60_000 },
      presence: new PresenceObject(state, { SESSION_SECRET: "ef".repeat(32) }),
      fetch: async () => new Response("sources:\n  - project: 1\n"),
      readFactory: async () => ({ found: false }),
      readRepositoryId: async () => ({ ok: true, id: "7", name: github.name, providerCreatedAt: null }),
    } as unknown as Parameters<typeof cloudActions>[0],
    presence,
  );
  const run = (task: string) => start({ runner: "h1", task, harness: "claude-code" });
  return { sql, github, run };
}

test("a host Start from the board records the work item's repository (#250)", async () => {
  const { sql, run: startOn } = world("registry-host");
  // No host socket is open, so sending the run fails after the repository was recorded.
  await expect(startOn("acme/app#7")).rejects.toThrow();
  expect(sql.exec("SELECT name FROM repository_names").toArray()).toEqual([{ name: "acme/app" }]);
  const [run] = sql.exec("SELECT id FROM sessions").toArray() as { id: string }[];
  expect(sql.exec("SELECT run_id FROM repository_runs").toArray()).toEqual([{ run_id: run!.id }]);
});

test("a host Start after a rename finds the delegation from before it", async () => {
  const w = world("registry-host-renamed");
  await expect(w.run("acme/app#7")).rejects.toThrow();
  w.github.name = "acme/web";
  expect(await w.run("acme/web#7")).toMatchObject({ changed: ["repository"] });
  expect(w.sql.exec("SELECT id FROM sessions").toArray()).toHaveLength(1);
});
