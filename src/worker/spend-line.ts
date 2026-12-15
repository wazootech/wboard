import type { Usage } from "@/backend/contract.ts";
import { openingSpend } from "@/backend/records.ts";
import type { SessionRecord } from "@/core/session.ts";
import type { SessionSpend } from "@/core/spend.ts";

/**
 * spendFrom is a session's spend line with its latest usage, ended when the session is. Without usage it is the
 * opening line, so ending a session that never reported any still closes its spend.
 */
export function spendFrom(record: SessionRecord, usage: Usage | undefined, endedAt?: number): SessionSpend {
  const ended = endedAt ? { endedAt } : {};
  if (!usage) return { ...openingSpend(record, record.nativeId), ...ended };
  const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, activeSeconds } = usage;
  const counts = { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, activeSeconds };
  return { ...openingSpend(record, record.nativeId), ...counts, cents: usage.cents ?? 0, ...ended };
}
