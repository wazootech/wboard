import type { DurableObjectState } from "@cloudflare/workers-types";
import type { RunRecord } from "@/core/run.ts";
import type { EventLog } from "@/worker/event-log.ts";
import { MessageEvents } from "@/worker/message-events.ts";
import { MessageStore } from "@/worker/messages.ts";
import { profileFor } from "@/worker/profile.ts";

/** openMessages opens the org's message store, whose events name people by profile and look a session up by ID. */
export function openMessages(
  storage: DurableObjectState["storage"],
  log: EventLog,
  runOf: (id: string) => RunRecord | undefined,
): MessageStore {
  const ownerOf = (userId: number, login: string) =>
    profileFor(storage.kv, { login, userId }, Date.now, { refreshLogin: false }).id;
  return new MessageStore(storage.sql, Date.now, undefined, new MessageEvents(log, runOf, ownerOf));
}
