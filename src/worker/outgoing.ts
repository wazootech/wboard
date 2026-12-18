import { isAddress } from "@/core/message.ts";
import type { Outgoing } from "@/presence/messages.ts";

const optional = (value: unknown) => value === undefined || typeof value === "string";

/** isOutgoing says whether a request body has the shape of a message to send. */
export const isOutgoing = (value: unknown): value is Outgoing => {
  const out = (value ?? {}) as Partial<Outgoing>;
  return (
    isAddress(out.to) &&
    typeof out.kind === "string" &&
    typeof out.body === "string" &&
    typeof out.idempotencyKey === "string" &&
    out.idempotencyKey !== "" &&
    optional(out.replyTo) &&
    optional(out.thread) &&
    (out.priority === undefined || out.priority === "normal" || out.priority === "urgent")
  );
};
