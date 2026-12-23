import { claudeCode } from "@/agent/claude-code.ts";
import { codex } from "@/agent/codex.ts";
import type { AgentAdapter, HookPayload } from "@/agent/contract.ts";
import { plainAgent } from "@/agent/plain.ts";

/** ADAPTERS holds each program that has its own adapter, in the order a client's name is matched. */
const LIST = [claudeCode, codex];
const ADAPTERS = new Map(LIST.map((adapter) => [adapter.id, adapter]));

/** agentFor picks the adapter for a harness name. A name without one of its own gets a plain adapter. */
export const agentFor = (harness: string): AgentAdapter => ADAPTERS.get(harness) ?? plainAgent(harness);

/** DEFAULT_AGENT is the program meant when nothing names one. */
export const DEFAULT_AGENT: AgentAdapter = claudeCode;

/**
 * attachedAgent is who a session attached as `harness` acts as: its adapter's name, or else the default's, as its hooks
 * would say.
 */
export const attachedAgent = (harness: string): string => (ADAPTERS.get(harness) ?? DEFAULT_AGENT).agent;

/** clientAgent picks the adapter an MCP client's name belongs to, if any. */
export const clientAgent = (name: string): AgentAdapter | undefined =>
  LIST.find((adapter) => adapter.presence.ownsClient?.(name.toLowerCase()));

/** hookAgent picks who sent a hook payload: an adapter that claims it, or else the default. */
export const hookAgent = (payload: HookPayload): AgentAdapter =>
  LIST.find((adapter) => adapter.presence.sentHook?.(payload)) ?? DEFAULT_AGENT;

/** SESSION_ENV is every adapter's session variables, which a started session must not inherit. */
export const SESSION_ENV: readonly string[] = LIST.flatMap((adapter) => adapter.presence.sessionEnv ?? []);
