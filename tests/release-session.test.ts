import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { holdInput, release } from "@/commands/claim.ts";
import { runHook } from "@/commands/hook.ts";
import { holdWhile } from "@/commands/run.ts";
import { createTools } from "@/mcp/tools.ts";
import { createPresenceClient, type PresenceClient } from "@/presence/client.ts";
import { handlePresence } from "@/presence/router.ts";
import { RunnerRegistry } from "@/presence/runners.ts";
import { PresenceStore } from "@/presence/store.ts";

const APP = "acme/app#7";
const APP_REPO = "repo_1f1f1f1f-1111-4222-8333-444444444444";
const WEB_REPO = "repo_2f2f2f2f-1111-4222-8333-444444444444";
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
  await release(APP, { config, session: "" });
  rmSync(dir, { recursive: true, force: true });
  expect(urls.map((url) => new URL(url).searchParams.get("session"))).toEqual([
    null,
    "from-env",
    "from-flag",
    "from-env",
  ]);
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

test("wboard_release takes the run to release, as the refusal of an unclear one asks", async () => {
  const tool = seen();
  const tools = createTools({ presence: () => tool.client, session: "mcp" } as Parameters<typeof createTools>[0]);
  const release = tools.find((t) => t.name === "wboard_release")!;
  expect(release.inputSchema).toMatchObject({ properties: { session: { type: "string" } }, required: ["task"] });
  await release.run({ task: APP, session: "other" });
  expect(tool.named).toEqual(["other"]);
  const store = new PresenceStore();
  store.put("ada", { task: APP, harness: "human", session: "one", activity: "claimed" }, undefined, APP_REPO);
  store.put("ada", { task: APP, harness: "human", session: "two", activity: "claimed" }, undefined, WEB_REPO);
  const url = "https://p/v1/presence/acme/app/7";
  const deps = { store, verify: async () => "ada", runners: new RunnerRegistry(), broadcast: () => {} };
  const request = new Request(url, { method: "DELETE", headers: { authorization: "bearer t" } });
  const refused = await handlePresence(request, deps);
  expect(refused.status).toBe(409);
  const { error } = (await refused.json()) as { error: string };
  expect(error).toContain("with --session on the command line, or wboard_release's session argument");
});

test("an empty session counts as left out, from the tool, the option and the environment", async () => {
  const tool = seen();
  const tools = createTools({ presence: () => tool.client, session: "mcp" } as Parameters<typeof createTools>[0]);
  await tools.find((t) => t.name === "wboard_release")!.run({ task: APP, session: "" });
  expect(tool.named).toEqual(["mcp"]);
  process.env.WBOARD_SESSION = "";
  expect(holdInput(APP, { session: "", harness: "human" }, "claimed").session).toEndWith(":human");
  process.env.WBOARD_SESSION = "from-env";
  expect(holdInput(APP, { session: "" }, "claimed").session).toBe("from-env");
  const hook = seen();
  process.env.WBOARD_TASK = APP;
  process.env.WBOARD_SESSION = "";
  await runHook({ hook_event_name: "SessionEnd", session_id: "x" }, { presence: () => hook.client, now: () => 0 });
  expect(hook.named[0]).not.toBe("");
});
