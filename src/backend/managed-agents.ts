import Anthropic from "@anthropic-ai/sdk";
import type {
  BackendAdapter,
  Capabilities,
  GitHubAccess,
  NativeStatus,
  StartedSession,
  StartSpec,
  Usage,
} from "@/backend/contract.ts";
import { readReport, type SessionReport } from "@/backend/goal.ts";
import { parseTask, sessionUrl, statusOf, usageOf } from "@/backend/managed-agents-map.ts";
import type { Fetch } from "@/github/client.ts";

/** ManagedAgentsConfig is the paying account's key and the agent and environment it runs sessions in. */
export interface ManagedAgentsConfig {
  apiKey: string;
  /** A Managed Agents agent (`agent_…`), created once in the paying account. */
  agentId: string;
  /** A cloud environment (`env_…`) that can reach github.com and api.github.com. */
  environmentId: string;
  fetch?: Fetch;
}

/** CAPABILITIES are what the #99 spike measured. Completion is wboard's to decide: a session idles, never finishes. */
export const CAPABILITIES: Capabilities = {
  canPushMessage: true,
  canPollInbox: true,
  canInterrupt: true,
  canResume: true,
  reportsUsage: true,
  reportsCost: true,
  deliveryLatencyMs: 1_000,
};

/** GH_TOKEN is the variable `gh` reads. The sandbox sees a placeholder; the token is added at egress (#101). */
const GH_TOKEN = "GH_TOKEN";
const MOUNT = "/workspace/repo";

/**
 * ManagedAgentsAdapter runs wboard sessions as Claude Managed Agents sessions. The repository resource gives git the
 * pilot's short-lived token through Anthropic's git proxy, and a vault credential gives `gh` the same token, so the
 * token never enters the sandbox and the refresh token never leaves wboard.
 */
export class ManagedAgentsAdapter implements BackendAdapter {
  readonly id = "managed-agents";
  readonly capabilities = CAPABILITIES;
  private readonly client: Anthropic;

  constructor(private readonly config: ManagedAgentsConfig) {
    const options = config.fetch ? { fetch: config.fetch as unknown as typeof fetch } : {};
    this.client = new Anthropic({ apiKey: config.apiKey, maxRetries: 1, timeout: 30_000, ...options });
  }

  async start(spec: StartSpec): Promise<StartedSession> {
    const ref = parseTask(spec.task);
    if (!ref) throw new Error(`not a task: ${spec.task}`);
    const beta = this.client.beta;
    const vault = await beta.vaults.create({
      display_name: `wboard ${spec.task}`,
      metadata: { wboard_task: spec.task },
    });
    await beta.vaults.credentials.create(vault.id, {
      display_name: "GitHub token for gh",
      auth: {
        type: "environment_variable",
        secret_name: GH_TOKEN,
        secret_value: spec.github.token,
        networking: { type: "limited", allowed_hosts: ["api.github.com"] },
        injection_location: { header: true },
      },
    });
    const session = await beta.sessions.create({
      agent: { type: "agent_with_overrides", id: this.config.agentId, model: spec.model },
      environment_id: this.config.environmentId,
      title: `wboard ${spec.task}`,
      metadata: { wboard_task: spec.task, wboard_intent: spec.idempotencyKey },
      async_tools: { type: "enabled" },
      budget: { type: "limit", max_list_cost: { amount: String(spec.budgetCents), currency: "USD" } },
      vault_ids: [vault.id],
      resources: [
        {
          type: "github_repository",
          url: `https://github.com/${ref.owner}/${ref.repo}`,
          mount_path: MOUNT,
          authorization_token: spec.github.token,
        },
      ],
      initial_events: [{ type: "user.message", content: [{ type: "text", text: spec.goal }] }],
    });
    const meta = { [this.id]: { vault: vault.id } };
    return { nativeId: session.id, url: sessionUrl(session.id), status: statusOf(session), meta };
  }

  /** status reads the session, and once a turn has ended, the report line of the agent's last message. */
  async status(nativeId: string): Promise<NativeStatus> {
    const session = await this.client.beta.sessions.retrieve(nativeId);
    if (session.status !== "idle") return statusOf(session);
    let reason: string | undefined;
    let report: SessionReport | undefined;
    for await (const event of this.client.beta.sessions.events.list(nativeId, { order: "desc", limit: 50 })) {
      if (event.type === "agent.message" && !report) {
        report = readReport(event.content.map((block) => (block.type === "text" ? block.text : "")).join("\n"));
      }
      if (event.type === "session.status_idle") reason ??= event.stop_reason.type;
      if (reason && (report || event.type === "agent.message")) break;
    }
    const status = statusOf(session, reason);
    return report && reason === "end_turn" ? { ...status, report } : status;
  }

  async send(nativeId: string, text: string): Promise<void> {
    await this.client.beta.sessions.events.send(nativeId, {
      events: [{ type: "user.message", content: [{ type: "text", text }] }],
    });
  }

  async interrupt(nativeId: string): Promise<void> {
    await this.client.beta.sessions.events.send(nativeId, { events: [{ type: "user.interrupt" }] });
  }

  /** stop ends the session and removes its vault, so the token it held stops working for it. */
  async stop(nativeId: string): Promise<void> {
    const session = await this.client.beta.sessions.retrieve(nativeId);
    if (session.status === "running") await this.interrupt(nativeId);
    if (session.status !== "terminated") await this.client.beta.sessions.archive(nativeId);
    for (const vault of session.vault_ids) await this.client.beta.vaults.delete(vault);
  }

  async usage(nativeId: string): Promise<Usage> {
    return usageOf(await this.client.beta.sessions.retrieve(nativeId));
  }

  /** rotateGitHub gives a running session a fresh token for git and for `gh`, without restarting it. */
  async rotateGitHub(nativeId: string, access: GitHubAccess): Promise<void> {
    const beta = this.client.beta;
    for await (const resource of beta.sessions.resources.list(nativeId)) {
      if (resource.type !== "github_repository") continue;
      await beta.sessions.resources.update(resource.id, { session_id: nativeId, authorization_token: access.token });
    }
    const session = await beta.sessions.retrieve(nativeId);
    for (const vault of session.vault_ids) {
      for await (const credential of beta.vaults.credentials.list(vault)) {
        const auth = { type: "environment_variable" as const, secret_value: access.token };
        await beta.vaults.credentials.update(credential.id, { vault_id: vault, auth });
      }
    }
  }
}
