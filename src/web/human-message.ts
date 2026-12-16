import { HUMAN_KIND } from "@/core/message.ts";
import type { MessageClient } from "@/presence/messages.ts";
import type { Actions } from "@/web/actions.ts";

/**
 * humanMessage sends a card's message through a person's own message client: as the person (no session header), so
 * the sender is never named by the page, labeled human, to the task, which reaches every session holding it. The
 * server refuses the label from any other caller. The page's draft key makes a retry send once.
 */
export const humanMessage =
  (client: MessageClient): Actions["message"] =>
  async ({ task, body, key }) => {
    await client.send({ to: { kind: "task", id: task }, kind: HUMAN_KIND, body, idempotencyKey: key });
  };
