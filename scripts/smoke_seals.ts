import type { Miniflare } from "miniflare";

/** driveSeals reads the seals route on real Durable Object SQLite, so its table, triggers and json_each query run. */
export async function driveSeals(mf: Miniflare): Promise<void> {
  const namespace = await mf.getDurableObjectNamespace("PRESENCE");
  const stub = namespace.get(namespace.idFromName("acme"));
  const base = "https://presence.internal/internal/seals/";
  const rebuilt = await stub.fetch(`${base}?rebuild`);
  if (rebuilt.status !== 200 || JSON.stringify(await rebuilt.json()) !== "{}") throw new Error("seal rebuild failed");
  const run = await stub.fetch(`${base}?run=ws_none`);
  if (run.status !== 200 || JSON.stringify(await run.json()) !== "[]") throw new Error("seal read failed");
  const post = await stub.fetch(base, { method: "POST", body: "{}" });
  if (post.status !== 409) throw new Error(`a bad seal got HTTP ${post.status}`);
}
