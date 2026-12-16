import type { MessageClient } from "@/presence/messages.ts";
import { type Actions, HUMAN_KIND } from "@/web/actions.ts";

/**
 * humanMessage sends a card's message through a person's own message client: as the person (no session header), so
 * the sender is never named by the page, labeled human, to the task, which reaches every session holding it.
 */
export const humanMessage =
  (client: MessageClient): Actions["message"] =>
  async ({ task, body }) => {
    await client.send({
      to: { kind: "task", id: task },
      kind: HUMAN_KIND,
      body,
      idempotencyKey: crypto.randomUUID(),
    });
  };
