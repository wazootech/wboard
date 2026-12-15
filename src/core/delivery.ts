import type { Capabilities } from "@/backend/contract.ts";

/**
 * Delivery is how a message reaches a session (#106). `push`: wboard puts it into the session (Managed Agents).
 * `hook`: the session's `wboard hook` checks its inbox after tool calls and before it stops. `poll`: the agent hears of
 * it only when it next calls a wboard tool.
 */
export type Delivery = "push" | "hook" | "poll";

/** DELIVERY_LATENCY says how soon a message reaches a session by each kind of delivery, for senders to read. */
export const DELIVERY_LATENCY: Record<Delivery, string> = {
  push: "within about a minute",
  hook: "within about 30 seconds while it works, and before it stops",
  poll: "when it next calls a wboard tool",
};

/** cloudDelivery is how messages reach a registered cloud session, from its adapter's capabilities. */
export const cloudDelivery = (capabilities: Capabilities | undefined): Delivery =>
  capabilities?.canPushMessage ? "push" : "poll";

/** leaseDelivery is how messages reach a lease holder: `hook` when `wboard hook` holds it (`hook-<id>`), else `poll`. */
export const leaseDelivery = (session: string): Delivery => (session.startsWith("hook-") ? "hook" : "poll");
