import { expect, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { cloudActions } from "@/hosted/start-actions.ts";
import type { PresenceClient } from "@/presence/client.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const HOST = { id: "h1", login: "ada", machine: "box", harnesses: ["claude-code"], runs: ["claude-code"] };

test("a host Start from the board records the work item's repository (#250)", async () => {
  const sql = memorySql();
  const kv = { get: () => undefined, put() {} };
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
      org: "registry-host",
      session: { login: "ada", userId: 42, csrf: "c", accessToken: "gh", expiresAt: Date.now() + 60_000 },
      presence: new PresenceObject(state, { SESSION_SECRET: "ef".repeat(32) }),
      fetch: async () => new Response("sources:\n  - project: 1\n"),
      readFactory: async () => ({ found: false }),
      readRepositoryId: async () => ({ ok: true, id: "7", name: "acme/app", providerCreatedAt: null }),
    } as unknown as Parameters<typeof cloudActions>[0],
    presence,
  );
  // No host socket is open, so sending the run fails after the repository was recorded.
  await expect(start({ runner: "h1", task: "acme/app#7", harness: "claude-code" })).rejects.toThrow();
  expect(sql.exec("SELECT name FROM repository_names").toArray()).toEqual([{ name: "acme/app" }]);
  const [run] = sql.exec("SELECT id FROM sessions").toArray() as { id: string }[];
  expect(sql.exec("SELECT run_id FROM repository_runs").toArray()).toEqual([{ run_id: run!.id }]);
});
