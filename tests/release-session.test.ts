import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { release } from "@/commands/claim.ts";
import { runHook } from "@/commands/hook.ts";
import { holdWhile } from "@/commands/run.ts";
import { createTools } from "@/mcp/tools.ts";
import { createPresenceClient, type PresenceClient } from "@/presence/client.ts";

const APP = "acme/app#7";
const env = { ...process.env };
afterEach(() => {
  mock.restore();
  process.env = { ...env };
});

/** seen is a presence client that records the session each release names. */
function seen() {
  const named: (string | undefined)[] = [];
  const client = {
    put: async () => ({ task: APP }),
    release: async (_task: string, session?: string) => void named.push(session),
  } as unknown as PresenceClient;
  return { named, client };
}

test("the client names the session in the query, and none when it knows none", async () => {
  const urls: string[] = [];
  const fetcher = async (url: unknown) => (urls.push(String(url)), new Response(null, { status: 204 }));
  const client = createPresenceClient("https://p", "t", fetcher as typeof fetch);
  await client.release(APP, "a b");
  await client.release(APP);
  expect(urls).toEqual(["https://p/v1/presence/acme/app/7?session=a+b", "https://p/v1/presence/acme/app/7"]);
});

test("the command sends a session it was told, never the default of a claim", async () => {
  const urls: string[] = [];
  spyOn(process.stdout, "write").mockImplementation(() => true);
  spyOn(globalThis, "fetch").mockImplementation((async (url: unknown) => {
    urls.push(String(url));
    return new Response(null, { status: 204 });
  }) as typeof fetch);
  const dir = mkdtempSync(join(tmpdir(), "wboard-release-"));
  const config = join(dir, "wboard.yml");
  writeFileSync(config, "org: acme\nsources:\n  - search: is:open\nserver: https://p\n");
  process.env.GITHUB_TOKEN = "t";
  delete process.env.WBOARD_SESSION;
  await release(APP, { config });
  process.env.WBOARD_SESSION = "from-env";
  await release(APP, { config });
  await release(APP, { config, session: "from-flag" });
  rmSync(dir, { recursive: true, force: true });
  expect(urls.map((url) => new URL(url).searchParams.get("session"))).toEqual([null, "from-env", "from-flag"]);
});

test("the hook, `run` and the MCP tool name the session they hold the item with", async () => {
  const hook = seen();
  process.env.WBOARD_TASK = APP;
  process.env.WBOARD_SESSION = "hooked";
  await runHook({ hook_event_name: "SessionEnd", session_id: "x" }, { presence: () => hook.client, now: () => 0 });
  const run = seen();
  const input = { task: APP, session: "ran", harness: "human", activity: "coding" as const };
  const child = { exited: Promise.resolve(0), kill: () => {} };
  const deps = { client: run.client, spawn: () => child, every: () => () => {}, onSignal: () => () => {}, warn() {} };
  await holdWhile(input, ["x"], deps);
  await holdWhile(input, ["x"], {
    ...deps,
    spawn: () => {
      throw new Error("no such command");
    },
  });
  const tool = seen();
  const tools = createTools({ presence: () => tool.client, session: "mcp" } as Parameters<typeof createTools>[0]);
  await tools.find((t) => t.name === "wboard_release")!.run({ task: APP });
  expect([hook.named, run.named, tool.named]).toEqual([["hooked"], ["ran", "ran"], ["mcp"]]);
});
