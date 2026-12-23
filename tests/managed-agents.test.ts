import { describe, expect, test } from "bun:test";
import { adapterProblems } from "@/backend/check.ts";
import { ManagedAgentsAdapter } from "@/backend/managed-agents.ts";
import { parseTask, statusOf, usageOf } from "@/backend/managed-agents-map.ts";
import type { Fetch } from "@/core/fetch.ts";

interface Call {
  method: string;
  path: string;
  body?: Record<string, unknown>;
}

const session = (over: Record<string, unknown> = {}) => ({
  id: "sesn_1",
  type: "session",
  status: "running",
  vault_ids: ["vlt_1"],
  usage: {
    input_tokens: 10,
    output_tokens: 20,
    cache_read_input_tokens: 30,
    cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 5 },
    active_seconds: 6.4,
    list_cost: { amount: "37", currency: "USD" },
  },
  ...over,
});

const MCP = "https://wboard.example/acme/mcp";

/** fakeApi answers the Managed Agents routes the adapter calls and records every request. */
function fakeApi(status = "running", events?: unknown[]) {
  const calls: Call[] = [];
  const fetcher: Fetch = async (input, init) => {
    const url = new URL(String(input));
    const text = typeof init?.body === "string" ? init.body : undefined;
    const call: Call = { method: init?.method ?? "GET", path: url.pathname, body: text ? JSON.parse(text) : undefined };
    calls.push(call);
    const json = (body: unknown) => Response.json(body);
    if (call.path === "/v1/vaults" && call.method === "POST") return json({ id: "vlt_1", type: "vault" });
    if (call.path.endsWith("/credentials") && call.method === "POST") return json({ id: "cred_1" });
    if (call.path === "/v1/sessions" && call.method === "POST") return json(session({ status }));
    if (call.path === "/v1/sessions/sesn_1/events" && call.method === "GET") {
      const idle = { type: "session.status_idle", id: "e1", stop_reason: { type: "budget_reached" } };
      return json({ data: events ?? [{ type: "span.model_request_end", id: "e2" }, idle], next_page: null });
    }
    if (call.path === "/v1/sessions/sesn_1") return json(session({ status }));
    if (call.path === "/v1/vaults/vlt_1/credentials" && call.method === "GET") {
      const github = { id: "cred_gh", auth: { type: "environment_variable", secret_name: "GH_TOKEN" } };
      const wboard = { id: "cred_wb", auth: { type: "static_bearer", mcp_server_url: MCP } };
      return json({ data: [github, wboard], next_page: null });
    }
    if (call.path === "/v1/sessions/sesn_1/resources" && call.method === "GET") {
      return json({ data: [{ id: "res_1", type: "github_repository" }], next_page: null });
    }
    return json({});
  };
  return { calls, fetcher };
}

const adapter = (fetcher: Fetch) =>
  new ManagedAgentsAdapter({ apiKey: "test-key", agentId: "agent_1", environmentId: "env_1", fetch: fetcher });

const spec = {
  task: "acme/app#7",
  goal: "Close acme/app#7 with a pull request whose CI is green.",
  model: "claude-sonnet-5-5",
  budgetCents: 500,
  github: { token: "test-gh-token" },
  idempotencyKey: "intent-1",
};

describe("the Managed Agents adapter", () => {
  test("its shape matches its capabilities", () => {
    expect(adapterProblems(adapter(fakeApi().fetcher))).toEqual([]);
  });

  test("start caps spend, picks the model, and hands the token only to the vault and the repository", async () => {
    const { calls, fetcher } = fakeApi();
    const started = await adapter(fetcher).start(spec);
    expect(started).toMatchObject({ nativeId: "sesn_1", status: { state: "running" } });
    expect(started.meta).toEqual({ "managed-agents": { vault: "vlt_1" } });
    const credential = calls.find((call) => call.path.endsWith("/credentials"))?.body?.auth;
    expect(credential).toMatchObject({ secret_name: "GH_TOKEN", networking: { allowed_hosts: ["api.github.com"] } });
    const create = calls.find((call) => call.path === "/v1/sessions" && call.method === "POST")?.body ?? {};
    expect(create.budget).toEqual({ type: "limit", max_list_cost: { amount: "500", currency: "USD" } });
    expect(create.agent).toEqual({ type: "agent_with_overrides", id: "agent_1", model: "claude-sonnet-5-5" });
    expect(create.vault_ids).toEqual(["vlt_1"]);
    expect(create.async_tools).toEqual({ type: "enabled" });
    expect(create.resources).toEqual([
      {
        type: "github_repository",
        url: "https://github.com/acme/app",
        mount_path: "/workspace/repo",
        authorization_token: "test-gh-token",
      },
    ]);
    const { resources: _resources, ...rest } = create;
    expect(JSON.stringify(rest)).not.toContain("test-gh-token");
  });

  test("with tools, the session's wboard token goes to the vault as a Bearer credential for the MCP server", async () => {
    const { calls, fetcher } = fakeApi();
    await adapter(fetcher).start({ ...spec, tools: { url: MCP, token: "wbs_test" } });
    const credentials = calls.filter((call) => call.path.endsWith("/credentials") && call.method === "POST");
    expect(credentials.map((call) => call.body?.auth)).toContainEqual({
      type: "static_bearer",
      token: "wbs_test",
      mcp_server_url: MCP,
    });
    const create = calls.find((call) => call.path === "/v1/sessions" && call.method === "POST")?.body ?? {};
    expect(JSON.stringify(create)).not.toContain("wbs_test");
  });

  test("rotating GitHub renews only the GitHub credential, never the wboard one", async () => {
    const { calls, fetcher } = fakeApi();
    await adapter(fetcher).rotateGitHub!("sesn_1", { token: "fresh" });
    const updated = calls.filter((call) => call.method === "POST" && /\/credentials\/cred_/.test(call.path));
    expect(updated.map((call) => call.path)).toEqual(["/v1/vaults/vlt_1/credentials/cred_gh"]);
  });

  test("an idle session's last stop reason says whether it waits or is blocked", async () => {
    const { fetcher } = fakeApi("idle");
    expect(await adapter(fetcher).status("sesn_1")).toEqual({ state: "idle", reason: "budget_reached" });
  });

  test("a session started without GitHub access gets no repository and no gh token (#140)", async () => {
    const { calls, fetcher } = fakeApi();
    const { github: _github, ...reviewer } = spec;
    await adapter(fetcher).start(reviewer);
    expect(calls.filter((call) => call.path.endsWith("/credentials") && call.method === "POST")).toEqual([]);
    const create = calls.find((call) => call.path === "/v1/sessions" && call.method === "POST")?.body ?? {};
    expect(create.resources).toEqual([]);
  });

  test("a session that fails to start deletes the vault made for it", async () => {
    const { calls, fetcher } = fakeApi();
    const failing: Fetch = (input, init) =>
      new URL(String(input)).pathname === "/v1/sessions" && init?.method === "POST"
        ? Promise.resolve(Response.json({ error: { type: "invalid_request_error" } }, { status: 400 }))
        : fetcher(input, init);
    await expect(adapter(failing).start(spec)).rejects.toThrow();
    await Bun.sleep(0);
    await Bun.sleep(0);
    expect(calls.filter((call) => call.method === "DELETE").map((call) => call.path)).toEqual(["/v1/vaults/vlt_1"]);
  });

  test("an ended turn reads a reviewer's verdict from its very last message only (#140)", async () => {
    const message = (text: string) => ({ type: "agent.message", id: text, content: [{ type: "text", text }] });
    const idle = { type: "session.status_idle", id: "e1", stop_reason: { type: "end_turn" } };
    const verdict = "Findings: none.\nBLOCKERS: 0\nWBOARD: REVIEW MERGE";
    const { fetcher } = fakeApi("idle", [idle, message(verdict)]);
    const merged = (await adapter(fetcher).status("sesn_1")).review;
    expect(merged).toMatchObject({ verdict: "merge", summary: "", findings: { blocking: 0, minor: 0, nit: 0 } });
    expect(merged?.outputHash).toMatch(/^[0-9a-f]{64}$/);
    const older = fakeApi("idle", [idle, message("still thinking"), message(verdict)]);
    expect((await adapter(older.fetcher).status("sesn_1")).review).toBeUndefined();
  });

  test("a refused MERGE says why, apart from the reason a writer or fixer shows (#170)", async () => {
    const text = "major: x\nBLOCKERS: 0\nWBOARD: REVIEW MERGE";
    const message = { type: "agent.message", id: "m1", content: [{ type: "text", text }] };
    const idle = { type: "session.status_idle", id: "e1", stop_reason: { type: "end_turn" } };
    const { fetcher } = fakeApi("idle", [idle, message]);
    const reason = "review refused: MERGE with a severity word on line 1";
    expect(await adapter(fetcher).status("sesn_1")).toMatchObject({ reason: "end_turn", refused: reason });
  });

  test("stop interrupts, archives, and removes the session's vault", async () => {
    const { calls, fetcher } = fakeApi("running");
    await adapter(fetcher).stop("sesn_1");
    const writes = calls.filter((call) => call.method !== "GET").map((call) => `${call.method} ${call.path}`);
    expect(writes).toEqual([
      "POST /v1/sessions/sesn_1/events",
      "POST /v1/sessions/sesn_1/archive",
      "DELETE /v1/vaults/vlt_1",
    ]);
  });
});

describe("Managed Agents mapping", () => {
  test("tasks split into owner, repo, and number", () => {
    expect(parseTask("acme/app#7")).toEqual({ owner: "acme", repo: "app", number: 7 });
    expect(parseTask("acme/app")).toBeUndefined();
    expect(parseTask("../etc#1")).toBeUndefined();
  });

  test("statuses and usage map to the contract", () => {
    expect(statusOf({ status: "rescheduling" })).toEqual({ state: "starting", reason: "rescheduling" });
    expect(statusOf({ status: "terminated" })).toEqual({ state: "ended" });
    expect(statusOf({ status: "idle" }, "refusal")).toEqual({ state: "idle", reason: "refusal", failed: true });
    expect(usageOf(session() as never)).toEqual({
      inputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 30,
      cacheWriteTokens: 9,
      activeSeconds: 6,
      cents: 37,
    });
  });
});
