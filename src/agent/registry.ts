import { claudeCode } from "@/agent/claude-code.ts";
import type { AgentAdapter } from "@/agent/contract.ts";
import { plainAgent } from "@/agent/plain.ts";

/** ADAPTERS holds each program that has its own adapter. A new agent is one more entry. */
const ADAPTERS = new Map([claudeCode].map((adapter) => [adapter.id, adapter]));

/** agentFor picks the adapter for a harness name. A name without one of its own gets a plain adapter. */
export const agentFor = (harness: string): AgentAdapter => ADAPTERS.get(harness) ?? plainAgent(harness);
