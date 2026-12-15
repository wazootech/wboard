/**
 * smoke_messages.ts drives the org message store (#102) inside the Miniflare run of worker_smoke.ts: a send, its
 * retry, an inbox read, a delivery move, and a refused move, all through the real PresenceObject and its SQLite.
 */

import type { Miniflare } from "miniflare";
import type { MessageRecord } from "@/core/message.ts";

/** driveMessages sends and moves a message in the acme PresenceObject, and checks the Worker hides the route. */
export async function driveMessages(mf: Miniflare, origin: string): Promise<void> {
  const namespace = await mf.getDurableObjectNamespace("PRESENCE");
  const stub = namespace.get(namespace.idFromName("acme"));
  const base = "https://presence.internal/internal/messages/";
  const draft = {
    from: { kind: "session", id: "ws_1" },
    to: { kind: "person", id: "bob" },
    kind: "question",
    body: "smoke",
    idempotencyKey: "smoke-1",
  };
  const send = () => stub.fetch(base, { method: "POST", body: JSON.stringify(draft) });
  const first = await send();
  const retry = await send();
  if (first.status !== 201 || retry.status !== 200) throw new Error(`sends got HTTP ${first.status}, ${retry.status}`);
  const { id } = (await first.json()) as MessageRecord;
  const inbox = (await (await stub.fetch(`${base}?to=person:bob`)).json()) as MessageRecord[];
  if (inbox.length !== 1 || inbox[0]?.id !== id) throw new Error("the inbox did not hold exactly the one message");
  const move = (state: string) => stub.fetch(`${base}${id}`, { method: "PATCH", body: JSON.stringify({ state }) });
  if ((await move("acknowledged")).status !== 200) throw new Error("acknowledging the message failed");
  if ((await move("queued")).status !== 409) throw new Error("an acknowledged message was requeued");
  const outside = await fetch(new URL("acme/internal/messages/", origin));
  if (outside.status !== 404) throw new Error(`the internal messages route answered outside with ${outside.status}`);
}
