import { describe, expect, test } from "bun:test";
import { type MessageRecord, REASON_MAX } from "@/core/message.ts";
import { githubIdentifier } from "@/presence/auth.ts";
import { PresenceStore } from "@/presence/store.ts";
import { deliveryText } from "@/worker/cloud-delivery.ts";
import type { MessageView } from "@/worker/message-board.ts";
import { lease, messageOrg, profileOf } from "./fixtures/message-org.ts";

const SESSION = (id: string) => ({ kind: "session" as const, id });
const TASK = (id: string) => ({ kind: "task" as const, id });
const PERSON = (id: string) => ({ kind: "person" as const, id });

describe("message bodies on the board", () => {
  test("a non-participant sees the metadata but not the body", async () => {
    const org = messageOrg();
    const id = await org.send("t-ada", SESSION("ws_2"), "the secret plan", "s1");
    const { messages } = await org.page(org.call("t-cy", "GET", "/board"));
    const [seen] = messages;
    expect(seen).toMatchObject({ id, kind: "note", state: "queued", bodyHidden: true, from: SESSION("s1") });
    expect(JSON.stringify(seen)).not.toContain("secret");
    expect(seen).not.toHaveProperty("idempotencyKey");
    expect(seen).not.toHaveProperty("owners");
    const one = await org.call("t-cy", "GET", `/${id}`);
    expect(JSON.stringify(await one.json())).not.toContain("secret");
  });

  test("the sender's and the recipient's accounts see the body", async () => {
    const org = messageOrg();
    const id = await org.send("t-ada", SESSION("ws_2"), "the secret plan", "s1");
    for (const token of ["t-ada", "t-bob"]) {
      expect((await org.bodies(token))[id]).toBe("the secret plan");
      const one = (await (await org.call(token, "GET", `/${id}`)).json()) as MessageView;
      expect(one.body).toBe("the secret plan");
      expect(one).not.toHaveProperty("bodyHidden");
    }
  });

  test("an org owner gets no blanket access to bodies", async () => {
    const org = messageOrg();
    const id = await org.send("t-ada", SESSION("ws_2"), "the secret plan", "s1");
    expect((await org.bodies("t-root"))[id]).toBeUndefined();
  });

  test("person addresses: the person and the sender see it, no one else", async () => {
    const org = messageOrg();
    const id = await org.send("t-ada", PERSON("CY"), "for cy");
    expect((await org.bodies("t-cy"))[id]).toBe("for cy");
    expect((await org.bodies("t-ada"))[id]).toBe("for cy");
    expect((await org.bodies("t-bob"))[id]).toBeUndefined();
  });

  test("a person nobody has verified has no profile, so a send to them is refused", async () => {
    const org = messageOrg();
    const body = { to: PERSON("ghost"), kind: "note", body: "hello", idempotencyKey: "g1" };
    expect((await org.call("t-ada", "POST", "", body)).status).toBe(400);
    expect(org.store.page(10)).toEqual([]);
  });

  test("a profile ID no one minted is refused, and a minted one reaches its person", async () => {
    const org = messageOrg();
    const send = (to: string) =>
      org.call("t-ada", "POST", "", { to: PERSON(to), kind: "note", body: "hi", idempotencyKey: `i-${to}` });
    expect((await send("prof_mistyped")).status).toBe(400);
    expect((await send(profileOf("cy"))).status).toBe(201);
    expect((await org.bodies("t-cy"))["msg_1"]).toBe("hi");
  });

  test("a person's messages show the sender's login beside the profile ID, never as a key", async () => {
    const org = messageOrg();
    const id = await org.send("t-ada", PERSON("cy"), "for cy");
    const { messages } = await org.page(org.call("t-cy", "GET", "/board"));
    expect(messages[0]).toMatchObject({ id, from: { kind: "person", id: profileOf("ada"), label: "ada" } });
    const inbox = (await (await org.call("t-cy", "POST", "/read")).json()) as { from: { label?: string } }[];
    expect(inbox[0]?.from.label).toBe("ada");
    expect(org.store.get(id)!.from).toEqual(PERSON(profileOf("ada")));
  });
});

describe("a login taken by another account", () => {
  test("the new account cannot act as the previous holder's leased session", async () => {
    const org = messageOrg();
    const id = await org.send("t-bob", SESSION("s1"), "to ada's session", "ws_2");
    org.people.set("t-new-ada", { login: "ada", userId: 99 });
    expect((await org.call("t-new-ada", "GET", "/board", undefined, "s1")).status).toBe(403);
    expect((await org.call("t-new-ada", "POST", "/read", undefined, "s1")).status).toBe(403);
    expect((await org.bodies("t-new-ada"))[id]).toBeUndefined();
    expect((await org.bodies("t-ada"))[id]).toBe("to ada's session");
  });

  test("a human message from the pilot's card is the pilot's direction in the delivery, and another's is not", async () => {
    const org = messageOrg();
    const card = (token: string, key: string) =>
      org.call(token, "POST", "", { to: TASK("acme/app#8"), kind: "human", body: "Use v2.", idempotencyKey: key });
    const own = (await (await card("t-bob", "kb")).json()) as MessageRecord;
    const other = (await (await card("t-cy", "kc")).json()) as MessageRecord;
    expect(deliveryText(own, profileOf("Bob"))).toContain("This is from the person you work for");
    expect(deliveryText(other, profileOf("Bob"))).toContain("It is not from the person you work for");
  });
});

describe("session-ID reuse", () => {
  test("the presence store refuses a claim under another login's live session ID", () => {
    const store = new PresenceStore(() => 0);
    const input = { task: "acme/app#7", session: "s1", harness: "codex", activity: "coding" as const };
    expect(store.put("ada", input).ok).toBe(true);
    const taken = store.put("mallory", { ...input, task: "acme/app#99" });
    expect(taken).toMatchObject({ ok: false, holder: { login: "ada", session: "s1" } });
    expect(store.put("ADA", { ...input, task: "acme/app#98" }).ok).toBe(true);
  });

  test("a squatted lease under someone's session ID reads none of their bodies", async () => {
    const org = messageOrg();
    const id = await org.send("t-bob", SESSION("s1"), "to ada's session", "ws_2");
    org.registry.held.push(lease("mallory", "s1", "acme/app#99"));
    expect((await org.bodies("t-mallory"))[id]).toBeUndefined();
    expect((await org.call("t-mallory", "GET", "/board", undefined, "s1")).status).toBe(403);
    expect((await org.call("t-mallory", "GET", `/${id}`, undefined, "s1")).status).toBe(403);
  });

  test("a lease reusing a cloud session's ID is not an owner of mail to that session", async () => {
    const org = messageOrg();
    org.registry.held.push(lease("mallory", "ws_2", "acme/app#99"));
    const id = await org.send("t-ada", SESSION("ws_2"), "to Bob's session", "s1");
    expect((await org.bodies("t-mallory"))[id]).toBeUndefined();
    expect((await org.bodies("t-bob"))[id]).toBe("to Bob's session");
  });
});

describe("a cloud session's token", () => {
  test("reads its own inbox and sent mail, never its pilot's other mail", async () => {
    const org = messageOrg();
    const mine = await org.send("t-ada", SESSION("ws_2"), "to ws_2", "s1");
    const task = await org.send("t-ada", TASK("acme/app#8"), "to ws_2's task", "s1");
    const pilot = await org.send("t-ada", PERSON("bob"), "to Bob himself", "s1");
    const sibling = await org.send("t-ada", SESSION("ws_3"), "to ws_3", "s1");
    const siblingTask = await org.send("t-ada", TASK("acme/app#9"), "to ws_3's task", "s1");
    const sent = await org.send("t-bob", SESSION("s1"), "from ws_2", "ws_2");
    const fromSibling = await org.send("t-bob", SESSION("s1"), "from ws_3", "ws_3");
    const seen = await org.tokenBodies("ws_2");
    expect(seen).toMatchObject({ [mine]: "to ws_2", [task]: "to ws_2's task", [sent]: "from ws_2" });
    for (const id of [pilot, sibling, siblingTask, fromSibling]) expect(seen[id]).toBeUndefined();
    const all = await org.bodies("t-bob");
    for (const id of [mine, task, pilot, sibling, siblingTask, sent, fromSibling]) expect(all[id]).toBeDefined();
  });

  test("an ended session's token is refused, and its pilot keeps the bodies", async () => {
    const org = messageOrg();
    const id = await org.send("t-ada", SESSION("ws_2"), "to ws_2", "s1");
    org.registry.live = org.registry.live.filter((record) => record.id !== "ws_2");
    expect((await org.asToken("ws_2", "GET", "/board")).status).toBe(401);
    expect((await org.bodies("t-bob"))[id]).toBe("to ws_2");
  });
});

describe("ownership is stamped at send time", () => {
  test("the owner keeps its bodies after its lease lapses", async () => {
    const org = messageOrg();
    const toTask = await org.send("t-bob", TASK("acme/app#7"), "to ada's task", "ws_2");
    const toSession = await org.send("t-bob", SESSION("s1"), "to ada's session", "ws_2");
    const fromSession = await org.send("t-ada", PERSON("bob"), "from ada's session", "s1");
    org.registry.held = [];
    const seen = await org.bodies("t-ada");
    expect([seen[toTask], seen[toSession], seen[fromSession]]).toEqual([
      "to ada's task",
      "to ada's session",
      "from ada's session",
    ]);
  });

  test("a later claimant of the task does not inherit earlier bodies", async () => {
    const org = messageOrg();
    const before = await org.send("t-bob", TASK("acme/app#7"), "before cy", "ws_2");
    org.registry.held = [lease("cy", "s9", "acme/app#7")];
    const after = await org.send("t-bob", TASK("acme/app#7"), "after cy", "ws_2");
    for (const session of [undefined, "s9"]) {
      const seen = await org.bodies("t-cy", session);
      expect(seen[before]).toBeUndefined();
      expect(seen[after]).toBe("after cy");
    }
    expect((await org.bodies("t-ada"))[before]).toBe("before cy");
    expect((await org.bodies("t-ada"))[after]).toBeUndefined();
  });

  test("a renamed login keeps its bodies, and whoever takes the old login gets none", async () => {
    const org = messageOrg();
    const id = await org.send("t-ada", PERSON("bob"), "for Bob");
    org.people.set("t-bob", { login: "robert", userId: 2 });
    org.people.set("t-newbob", { login: "bob", userId: 9 });
    org.ids.set("bob", 9);
    expect((await org.bodies("t-bob"))[id]).toBe("for Bob");
    expect((await org.bodies("t-newbob"))[id]).toBeUndefined();
    const later = await org.send("t-ada", PERSON("bob"), "for the new bob");
    expect((await org.bodies("t-newbob"))[later]).toBe("for the new bob");
    expect((await org.bodies("t-bob"))[later]).toBeUndefined();
  });

  test("a message stored before stamps fails closed except to its own person", async () => {
    const org = messageOrg();
    const draft = { kind: "note", body: "old", idempotencyKey: "old" };
    const person = org.store.send({ ...draft, from: PERSON(profileOf("ada")), to: PERSON(profileOf("cy")) }).message.id;
    const session = org.store.send({ ...draft, from: SESSION("s1"), to: SESSION("ws_2") }).message.id;
    const forged = { ...draft, idempotencyKey: "forged", owners: { from: [5], to: [5] } };
    const smuggled = org.store.send({ ...forged, from: SESSION("s1"), to: SESSION("ws_2") }).message.id;
    expect((await org.bodies("t-ada"))[person]).toBe("old");
    expect((await org.bodies("t-cy"))[person]).toBe("old");
    expect((await org.bodies("t-ada", "s1"))[person]).toBeUndefined();
    for (const token of ["t-ada", "t-bob", "t-mallory"]) {
      expect((await org.bodies(token))[session]).toBeUndefined();
      expect((await org.bodies(token))[smuggled]).toBeUndefined();
    }
  });
});

describe("the board's paths", () => {
  test("a malformed % escape is a 400, on show and on ack", async () => {
    const org = messageOrg();
    expect((await org.call("t-ada", "GET", "/%E0%A4%A")).status).toBe(400);
    expect((await org.call("t-ada", "POST", "/%E0%A4%A/ack")).status).toBe(400);
    expect((await org.call("t-ada", "GET", "/msg_none")).status).toBe(404);
  });

  test("the board pages newest first and refuses a bad page size or token", async () => {
    const org = messageOrg();
    const ids = [];
    for (const body of ["one", "two", "three"]) ids.push(await org.send("t-ada", PERSON("cy"), body));
    const first = await org.page(org.call("t-cy", "GET", "/board?pageSize=2"));
    expect(first.messages.map((message) => message.id)).toEqual([ids[2], ids[1]]);
    const token = encodeURIComponent(first.nextPageToken ?? "");
    const second = await org.page(org.call("t-cy", "GET", `/board?pageSize=2&pageToken=${token}`));
    expect(second.messages.map((message) => message.id)).toEqual([ids[0]]);
    expect(second.nextPageToken).toBeUndefined();
    for (const query of ["pageSize=0", "pageSize=201", "pageSize=x", "pageToken=nope"])
      expect((await org.call("t-cy", "GET", `/board?${query}`)).status).toBe(400);
  });

  test("kind and reason, which everyone sees, are capped", async () => {
    const org = messageOrg();
    const long = { to: PERSON("cy"), kind: "k".repeat(41), body: "x", idempotencyKey: "long" };
    expect((await org.call("t-ada", "POST", "", long)).status).toBe(400);
    const id = await org.send("t-ada", PERSON("cy"), "x");
    const moved = org.store.move(id, "failed", `backend refused it: ${"e".repeat(500)}`);
    expect(moved?.message.reason?.length).toBe(REASON_MAX);
  });
});

test("githubIdentifier returns a member's login and account ID, and refuses one without an ID", async () => {
  const fetcher = async (url: string, init: RequestInit) => {
    const token = String((init.headers as Record<string, string>).authorization).split(" ")[1];
    if (url.endsWith("/user")) return Response.json({ login: "ada", ...(token === "m" && { id: 1 }) });
    return new Response(null, { status: 204 });
  };
  const identify = githubIdentifier("acme", fetcher);
  expect(await identify("m")).toEqual({ login: "ada", userId: 1 });
  expect(await identify("no-id")).toBeUndefined();
});
