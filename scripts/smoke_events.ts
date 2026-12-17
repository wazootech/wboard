import type { Miniflare } from "miniflare";

/** driveEvents reads the event log's stats, which creates its tables and triggers in a real SQLite Durable Object. */
export async function driveEvents(mf: Miniflare): Promise<void> {
  const namespace = await mf.getDurableObjectNamespace("PRESENCE");
  const stub = namespace.get(namespace.idFromName("acme"));
  const stats = (await (await stub.fetch("https://presence.internal/internal/events/stats")).json()) as {
    count: number;
  };
  if (stats.count !== 0) throw new Error("a new org's event log is not empty");
}
