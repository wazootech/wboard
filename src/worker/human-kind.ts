import { type Address, HUMAN_KIND } from "@/core/message.ts";
import type { Caller, Registry } from "@/worker/mailbox.ts";

/** HumanSend is what deciding whether a send may carry the human label reads. */
export interface HumanSend {
  caller: Caller;
  /** named says whether the call sent SESSION_HEADER at all, even blank. The card sends none. */
  named: boolean;
  to: Address;
  registry: Registry;
}

/** Refusal is why the message API turns a send away: its HTTP status and the error it answers with. */
export interface Refusal {
  status: number;
  error: string;
}

/** isHeld says whether a lease or a live cloud session holds the task. */
const isHeld = (task: string, registry: Registry) =>
  registry.held.some((record) => record.task === task) || registry.live.some((record) => record.task === task);

/**
 * humanRefusal says why a send may not carry the human label (#161), or undefined when it may. Only a person calling
 * without naming a session, as a board card does, sends it, and only to a task that someone holds now. Any call that
 * sends a session header, registered, unknown, or blank, is refused, so an agent cannot dress its own mail up as its
 * person's.
 */
export function humanRefusal({ caller, named, to, registry }: HumanSend): Refusal | undefined {
  if (named || caller.from.kind !== "person") {
    return { status: 400, error: `the ${HUMAN_KIND} kind is reserved for a person's message from a board card` };
  }
  if (to.kind !== "task") return { status: 400, error: `a ${HUMAN_KIND} message goes to a work item` };
  if (!isHeld(to.id, registry)) return { status: 409, error: `no session holds ${to.id}` };
  return undefined;
}
