import { expect, test } from "bun:test";
import { loggedProfile, messageOrg } from "./fixtures/message-org.ts";

const TASK = { kind: "task" as const, id: "acme/app#8" };

test("a task message acknowledged through the API is logged as the caller who acknowledged it", async () => {
  const org = messageOrg(true);
  const id = await org.send("t-ada", TASK, "hello");
  const ack = await org.call("t-bob", "POST", `/${id}/ack`, undefined, "ws_2");
  expect(ack.status).toBe(200);
  const event = org.log.range(0, 20).find((entry) => entry.kind === "message_acknowledged");
  expect(event?.actor).toEqual({ kind: "agent_run", profile_id: loggedProfile(2), agent_profile_id: null });
  expect(event?.subject.run_id).toBe("ws_2");
});

test("a person's acknowledgement of a message to a task is logged as that person", async () => {
  const org = messageOrg(true);
  const person = await org.send("t-ada", { kind: "person" as const, id: loggedProfile(2) }, "hi");
  expect((await org.call("t-bob", "POST", `/${person}/ack`)).status).toBe(200);
  const event = org.log.range(0, 20).find((entry) => entry.kind === "message_acknowledged");
  expect(event?.actor).toEqual({ kind: "human", profile_id: loggedProfile(2), agent_profile_id: null });
  expect(event?.subject.run_id).toBeNull();
});

test("a body with a lone surrogate is answered 400, and logs nothing", async () => {
  const org = messageOrg(true);
  const body = { to: TASK, kind: "note", body: "cut \ud800", idempotencyKey: "k" };
  const sent = await org.call("t-ada", "POST", "", body);
  expect(sent.status).toBe(400);
  expect(((await sent.json()) as { error: string }).error).toContain("well-formed Unicode");
  expect(org.log.stats().count).toBe(0);
});
