import { describe, expect, test } from "bun:test";
import type { SessionRecord } from "@/core/session.ts";
import type { MessageView, Registry } from "@/worker/mailbox.ts";
import { MessageStore } from "@/worker/messages.ts";
import { handleMessagesApi } from "@/worker/messages-api.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const LOGINS: Record<string, string> = { "t-ada": "ada", "t-bob": "Bob", "t-cy": "cy", "t-owner": "root" };

/** org has ada's lease s1 on app#7 and Bob's cloud session ws_2 on app#8. cy and root (an org owner) hold nothing. */
function org() {
  const store = new MessageStore(memorySql(), () => 1_000);
  const registry: Registry = {
    held: [
      {
        login: "ada",
        session: "s1",
        task: "acme/app#7",
        harness: "codex",
        phase: "coding",
        claimedAt: 0,
        seenAt: 0,
        expiresAt: 1e15,
      },
    ],
    live: [
      { id: "ws_2", pilot: "Bob", task: "acme/app#8", harness: "claude", adapter: "managed-agents" } as SessionRecord,
    ],
  };
  const verify = async (token: string) => LOGINS[token];
  const get = (token: string, path: string) =>
    handleMessagesApi(
      new Request(`https://p.test/v1/messages${path}`, { headers: { authorization: `bearer ${token}` } }),
      {
        verify,
        registry: () => registry,
        store: () => store,
      },
    );
  store.send({
    from: { kind: "session", id: "s1" },
    to: { kind: "session", id: "ws_2" },
    kind: "question",
    body: "the secret plan",
    idempotencyKey: "k1",
  });
  return { get };
}

const board = async (get: ReturnType<typeof org>["get"], token: string) =>
  (await (await get(token, "/board")).json()) as MessageView[];

describe("message bodies", () => {
  test("a non-participant sees the metadata but not the body", async () => {
    const { get } = org();
    const [seen] = await board(get, "t-cy");
    expect(seen).toMatchObject({ id: "msg_" + seen?.id.slice(4), kind: "question", state: "queued", bodyHidden: true });
    expect(seen?.from).toEqual({ kind: "session", id: "s1" });
    expect(JSON.stringify(seen)).not.toContain("secret");
    expect(seen).not.toHaveProperty("idempotencyKey");
    const one = await get("t-cy", `/${seen?.id}`);
    expect(JSON.stringify(await one.json())).not.toContain("secret");
  });

  test("the sender's and the recipient's accounts see the body", async () => {
    const { get } = org();
    for (const token of ["t-ada", "t-bob"]) {
      const [seen] = await board(get, token);
      expect(seen).toMatchObject({ body: "the secret plan" });
      expect(seen).not.toHaveProperty("bodyHidden");
      const one = (await (await get(token, `/${seen?.id}`)).json()) as MessageView;
      expect(one.body).toBe("the secret plan");
    }
  });

  test("an org owner gets no blanket access to bodies", async () => {
    const { get } = org();
    const [seen] = await board(get, "t-owner");
    expect(seen).toMatchObject({ bodyHidden: true });
    expect(seen).not.toHaveProperty("body");
  });

  test("an unknown message is a 404", async () => {
    expect((await org().get("t-ada", "/msg_none")).status).toBe(404);
  });
});
