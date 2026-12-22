import type { MessageDraft, MessageOwners, MessageRecord } from "@/core/message.ts";
import type { RepoId } from "@/core/scm/types.ts";

/** MESSAGE_TTL_MS is how long an undelivered message waits when its sender sets no expiry. */
export const MESSAGE_TTL_MS = 7 * 86_400_000;

/**
 * buildMessage is a queued message from a draft: stamped with its owners, and joined to its parent's thread. Only
 * `owners` stamps owners: a draft that carries its own is ignored.
 */
export function buildMessage(
  draft: MessageDraft,
  at: { id: string; now: number; parent?: MessageRecord; owners?: MessageOwners; toRepo?: RepoId },
): MessageRecord {
  const { id, now, parent, owners, toRepo } = at;
  const { owners: _claimed, toRepo: _repo, ...fields } = draft as MessageDraft & { owners?: unknown; toRepo?: unknown };
  return {
    ...fields,
    id,
    thread: parent?.thread ?? draft.thread ?? id,
    priority: draft.priority ?? "normal",
    expiresAt: draft.expiresAt ?? now + MESSAGE_TTL_MS,
    state: "queued",
    attempts: 0,
    at: { queued: now },
    createdAt: now,
    updatedAt: now,
    ...(owners && { owners }),
    ...(toRepo && { toRepo }),
  };
}
