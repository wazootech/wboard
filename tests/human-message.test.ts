import { describe, expect, test } from "bun:test";
import type { MessageRecord } from "@/core/message.ts";
import { createMessageClient } from "@/presence/messages.ts";
import { deliveryText } from "@/worker/cloud-delivery.ts";
import { type Actions, handleAction } from "@/web/actions.ts";
import { humanMessage } from "@/web/human-message.ts";
import { messageOrg } from "./fixtures/message-org.ts";

const H = "http://127.0.0.1:4800";

/** cardActions is the card's message action for `token`, wired to the org's message API as that person. */
function cardActions(token: string): Actions {
  const org = messageOrg();
  const fetcher = (url: string, init: { method?: string; body?: string; headers: Record<string, string> }) =>
    org.call(
      token,
      init.method ?? "GET",
      new URL(url).pathname.slice("/v1/messages".length),
      init.body && JSON.parse(init.body),
    );
  const client = createMessageClient("https://p.test", token, "", fetcher as never);
  const actions: Actions = {
    token: "tok",
    runners: async () => [],
    start: async () => {},
    message: humanMessage(client),
  };
  cardActions.org = org;
  return actions;
}
cardActions.org = messageOrg();

const post = (actions: Actions, body: unknown, headers: Record<string, string> = {}) =>
  handleAction(
    new Request(`${H}/api/message`, {
      method: "POST",
      headers: { origin: H, "content-type": "application/json", "x-wboard-token": "tok", ...headers },
      body: JSON.stringify(body),
    }),
    actions,
  )!;

describe("a human message from the card", () => {
  test("reaches a local session holding the task, labeled human and from the person", async () => {
    const actions = cardActions("t-cy");
    const response = await post(actions, { task: "acme/app#7", body: "  please stop  " });
    expect(response?.status).toBe(202);
    const inbox = (await (
      await cardActions.org.call("t-ada", "POST", "/read", undefined, "s1")
    ).json()) as MessageRecord[];
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ kind: "human", body: "please stop", from: { kind: "person", id: "cy" } });
    expect(deliveryText(inbox[0]!)).toContain("human message");
  });

  test("reaches a cloud session on the task", async () => {
    const actions = cardActions("t-cy");
    expect((await post(actions, { task: "acme/app#8", body: "status?" }))?.status).toBe(202);
    const inbox = (await (
      await cardActions.org.call("t-bob", "POST", "/read", undefined, "ws_2")
    ).json()) as MessageRecord[];
    expect(inbox).toMatchObject([{ kind: "human", body: "status?", from: { kind: "person", id: "cy" } }]);
  });

  test("is refused for someone who is not an org member", async () => {
    const response = await post(cardActions("t-nobody"), { task: "acme/app#7", body: "hi" });
    expect(response?.status).toBe(502);
    expect(cardActions.org.store.inbox([{ kind: "task", id: "acme/app#7" }])).toHaveLength(0);
  });

  test("is refused from another site, and without a body", async () => {
    const actions = cardActions("t-cy");
    expect((await post(actions, { task: "acme/app#7", body: "hi" }, { origin: "http://evil.example" }))?.status).toBe(
      403,
    );
    expect((await post(actions, { task: "acme/app#7", body: "   " }))?.status).toBe(400);
    expect((await post(actions, { body: "hi" }))?.status).toBe(400);
  });
});
