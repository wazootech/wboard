import { expect, test } from "bun:test";
import { cloud, lease, loggedProfile, messageOrg } from "./fixtures/message-org.ts";

const TASK = { kind: "task" as const, id: "acme/app#8" };

test("a task message acknowledged through the API is logged as the caller who acknowledged it", async () => {
  const org = messageOrg(true);
  const id = await org.send("t-ada", TASK, "hello");
  const ack = await org.call("t-bob", "POST", `/${id}/ack`, undefined, "ws_2");
  expect(ack.status).toBe(200);
  const event = org.log.range(0, 20).find((entry) => entry.kind === "message_acknowledged");
  expect(event?.actor).toEqual({
    kind: "agent_run",
    profile_id: loggedProfile(2),
    agent_profile_id: null,
  });
  expect(event?.subject.run_id).toBe("ws_2");
});

test("a person's acknowledgement of a message to a task is logged as that person", async () => {
  const org = messageOrg(true);
  const person = await org.send("t-ada", { kind: "person" as const, id: loggedProfile(2) }, "hi");
  expect((await org.call("t-bob", "POST", `/${person}/ack`)).status).toBe(200);
  const event = org.log.range(0, 20).find((entry) => entry.kind === "message_acknowledged");
  expect(event?.actor).toEqual({
    kind: "human",
    profile_id: loggedProfile(2),
    agent_profile_id: null,
  });
  expect(event?.subject.run_id).toBeNull();
});

test("a body with a lone surrogate is answered 400, and logs nothing", async () => {
  const org = messageOrg(true);
  const body = {
    to: TASK,
    kind: "note",
    body: "cut \ud800",
    idempotencyKey: "k",
  };
  const sent = await org.call("t-ada", "POST", "", body);
  expect(sent.status).toBe(400);
  expect(((await sent.json()) as { error: string }).error).toContain("well-formed Unicode");
  expect(org.log.stats().count).toBe(0);
});

test("a lease named after an ended run is not that run, in a send or an acknowledgement", async () => {
  const org = messageOrg(true);
  org.ended.push({
    ...cloud("ws_1", "Bob", 2, "acme/other#1"),
    state: "completed",
  });
  org.registry.held.push({ ...lease("Bob", "ws_1", "acme/app#8"), profile: loggedProfile(2) });
  const id = await org.send("t-bob", { kind: "person", id: loggedProfile(1) }, "hi", "ws_1");
  expect((await org.call("t-ada", "POST", `/${id}/ack`)).status).toBe(200);
  const mine = await org.send("t-ada", TASK, "task");
  expect((await org.call("t-bob", "POST", `/${mine}/ack`, undefined, "ws_1")).status).toBe(200);
  const events = org.log.range(0, 20).filter((entry) => entry.kind.startsWith("message_"));
  expect(events.map((entry) => entry.subject.run_id)).toEqual([null, null, null, null]);
  expect(events.map((entry) => entry.subject.work_item)).toEqual([null, null, "acme/app#8", "acme/app#8"]);
  expect(JSON.stringify(events.map((entry) => entry.detail))).not.toContain("ws_1");
});
