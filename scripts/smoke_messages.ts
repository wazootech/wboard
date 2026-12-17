/**
 * smoke_messages.ts drives the org message store (#102) inside the Miniflare run of worker_smoke.ts: a send, its
 * retry, an inbox read, a delivery move, and a refused move, all through the real PresenceObject and its SQLite. It
 * then drives the message API the tools use (#103) through the Worker, with GitHub tokens, as two people.
 */

import type { Miniflare } from "miniflare";
import type { MessageRecord } from "@/core/message.ts";
import { createPresenceClient } from "@/presence/client.ts";
import { createMessageClient } from "@/presence/messages.ts";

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

/** driveMessageApi has bob message ada's session through its task, and ada read, acknowledge, and reply. */
export async function driveMessageApi(base: string): Promise<void> {
  const presence = createPresenceClient(base, "t-ada");
  await presence.put({ task: "acme/app#9", session: "sm1", harness: "codex", activity: "coding" });
  const ada = createMessageClient(base, "t-ada", "sm1");
  const bob = createMessageClient(base, "t-bob", "bob-cli");
  if (!(await bob.sessions()).some((session) => session.id === "sm1")) throw new Error("sessions did not list sm1");
  const to = { kind: "task" as const, id: "acme/app#9" };
  const sent = await bob.send({ to, kind: "question", body: "smoke?", idempotencyKey: "api-1" });
  const again = await bob.send({ to, kind: "question", body: "smoke?", idempotencyKey: "api-1" });
  if (!sent.created || again.created || !sent.message.from.id.startsWith("prof_"))
    throw new Error("the send was not bob's, once");
  const waiting = await ada.waiting();
  if (waiting.count !== 1 || waiting.unseen !== 1) throw new Error("ada's session did not see one unread message");
  const [read] = await ada.inbox();
  if (read?.state !== "seen") throw new Error("reading the inbox did not mark the message seen");
  if (read.from.id !== sent.message.from.id || read.from.label !== "bob")
    throw new Error("the sender is not bob's profile");
  if ((await ada.ack(read.id)).state !== "acknowledged") throw new Error("the acknowledgement did not take");
  const reply = await ada.send({
    to: sent.message.from,
    kind: "note",
    body: "yes",
    idempotencyKey: "api-2",
    replyTo: read.id,
  });
  if (reply.message.from.id !== "sm1" || reply.message.thread !== read.id) throw new Error("the reply was misfiled");
  if ((await bob.inbox()).length !== 1) throw new Error("bob did not get the reply");
  await presence.release("acme/app#9");
}
