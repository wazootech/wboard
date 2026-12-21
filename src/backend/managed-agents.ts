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
import { createSessionVault, rotateVaultGitHub } from "@/backend/managed-agents-vault.ts";
import { readReview } from "@/backend/review-policy/read-review.ts";
import { findingsOf, readVerdict } from "@/backend/review-policy/verdict.ts";
import type { Fetch } from "@/core/fetch.ts";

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
    if (!ref) throw new Error(`not a work item: ${spec.task}`);
    const beta = this.client.beta;
    const vault = { id: await createSessionVault(beta, spec) };
    let session: Awaited<ReturnType<typeof beta.sessions.create>>;
    try {
      session = await beta.sessions.create({
        agent: { type: "agent_with_overrides", id: this.config.agentId, model: spec.model },
        environment_id: this.config.environmentId,
        title: `wboard ${spec.task}`,
        metadata: { wboard_task: spec.task, wboard_intent: spec.idempotencyKey },
        async_tools: { type: "enabled" },
        budget: { type: "limit", max_list_cost: { amount: String(spec.budgetCents), currency: "USD" } },
        vault_ids: [vault.id],
        // A session without a GitHub credential, such as a reviewer (#140), gets no repository mount either.
        resources: spec.github
          ? [
              {
                type: "github_repository",
                url: `https://github.com/${ref.owner}/${ref.repo}`,
                mount_path: MOUNT,
                authorization_token: spec.github.token,
              },
            ]
          : [],
        initial_events: [{ type: "user.message", content: [{ type: "text", text: spec.goal }] }],
      });
    } catch (error) {
      // The vault was made for this session alone; without the session, nothing else would ever delete it.
      await beta.vaults.delete(vault.id).catch(() => {});
      throw error;
    }
    const meta = { [this.id]: { vault: vault.id } };
    return { nativeId: session.id, url: sessionUrl(session.id), status: statusOf(session), meta };
  }

  /**
   * status reads the session, and once a turn has ended, the report line of the agent's last message and, for a
   * reviewer, the verdict line of its very last one. The message text itself is never kept.
   */
  async status(nativeId: string): Promise<NativeStatus> {
    const session = await this.client.beta.sessions.retrieve(nativeId);
    if (session.status !== "idle") return statusOf(session);
    let reason: string | undefined;
    let report: SessionReport | undefined;
    let last: string | undefined;
    for await (const event of this.client.beta.sessions.events.list(nativeId, { order: "desc", limit: 50 })) {
      if (event.type === "agent.message" && !report) {
        const text = event.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
        last ??= text;
        report = readReport(text);
      }
      if (event.type === "session.status_idle") reason ??= event.stop_reason.type;
      if (reason && (report || event.type === "agent.message")) break;
    }
    const status = statusOf(session, reason);
    if (reason !== "end_turn") return status;
    const review = last === undefined ? undefined : readReview(last);
    return { ...status, ...(report && { report }), ...(review && { review }) };
  }

  /** findings reads a reviewer's last message again and returns its findings, when it ends in an ITERATE verdict. */
  async findings(nativeId: string): Promise<string | undefined> {
    for await (const event of this.client.beta.sessions.events.list(nativeId, { order: "desc", limit: 50 })) {
      if (event.type !== "agent.message") continue;
      const text = event.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
      return readVerdict(text)?.verdict === "iterate" ? findingsOf(text) : undefined;
    }
    return undefined;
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
    await rotateVaultGitHub(beta, session.vault_ids, access.token);
  }
}
