import type { Capabilities, Usage } from "@/backend/contract.ts";

/**
 * The agent adapter (#396). A backend (#88) says where a run happens; an agent says which program does the work on a
 * host. wboard speaks only this contract about a run, and anything one program needs stays in its adapter.
 */

/** AgentCapabilities says what an adapter can promise about its runs, in the backend contract's words. */
export type AgentCapabilities = Pick<Capabilities, "reportsUsage" | "reportsCost">;

/** AgentResult is what a headless run's stdout said. A field the program did not report is absent, never a guess. */
export interface AgentResult {
  /** text is the final message, empty when the output is spoiled. */
  text: string;
  /** failed is true when the program said the run ended in an error. */
  failed?: boolean;
  /** reason is one line of the program's own error, safe to log. It is absent when the output reports none. */
  reason?: string;
  /** spoiled is true for structured output that is cut off or mixed, so nothing in it can be trusted. */
  spoiled?: boolean;
  usage?: Usage;
  /** listCents is what the run would cost at API list price. */
  listCents?: number;
}

/** AgentAdapter is one program that does the work of a run. */
export interface AgentAdapter {
  /** id is the harness name, as `host.runs` and a run name it. */
  readonly id: string;
  readonly capabilities: AgentCapabilities;
  /** readResult reads everything a headless run printed on stdout. */
  readResult(stdout: string): AgentResult;
}
