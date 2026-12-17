import { describe, expect, test } from "bun:test";
import { createPresenceClient } from "@/presence/client.ts";
import { handlePresence } from "@/presence/router.ts";
import { RunnerRegistry } from "@/presence/runners.ts";
import { snapshotText } from "@/presence/sockets.ts";
import { PresenceStore } from "@/presence/store.ts";
import { eventOnWire, readEvent, type PresenceInput, type PresenceRecord } from "@/presence/types.ts";

const input = (): PresenceInput => ({ task: "acme/app#1", session: "s1", harness: "human", activity: "coding" });
const record = (): PresenceRecord => ({ ...input(), login: "ada", claimedAt: 0, seenAt: 0, expiresAt: 1 });

describe("served records carry both activity and the old phase", () => {
  const store = new PresenceStore();
  const deps = {
    store,
    runners: new RunnerRegistry(),
    verify: async (token: string) => (token === "t-ada" || token === "t-bob" ? token.slice(2) : undefined),
    broadcast: () => {},
  };
  const call = (method: string, token: string, body?: unknown) =>
    handlePresence(
      new Request("http://x/v1/presence/acme/app/1", {
        method,
        headers: { authorization: `bearer ${token}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      deps,
    );

  test("PUT response, 409 holder and GET list", async () => {
    const put = await call("PUT", "t-ada", { session: "s1", harness: "human", activity: "coding" });
    expect(await put.json()).toMatchObject({ activity: "coding", phase: "coding" });
    const refused = await call("PUT", "t-bob", { session: "s2", harness: "human" });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { holder: unknown }).holder).toMatchObject({
      activity: "coding",
      phase: "coding",
    });
    const list = await handlePresence(
      new Request("http://x/v1/presence", { headers: { authorization: "bearer t-ada" } }),
      deps,
    );
    expect(await list.json()).toMatchObject([{ activity: "coding", phase: "coding" }]);
  });
  test("a snapshot and a put event", () => {
    const snapshot = JSON.parse(snapshotText(store)) as { records: unknown[] };
    expect(snapshot.records).toMatchObject([{ activity: "coding", phase: "coding" }]);
    expect(eventOnWire({ type: "put", record: record() })).toMatchObject({ record: { phase: "coding" } });
    expect(eventOnWire({ type: "release", task: "acme/app#1" })).toEqual({ type: "release", task: "acme/app#1" });
  });
});

describe("reading the old shape", () => {
  const { activity: _, ...old } = record();
  const coding = { ...old, phase: "coding" } as unknown as PresenceRecord;
  const claimed = { ...old, phase: "claimed" } as unknown as PresenceRecord;

  test("readEvent reads snapshot and put records that only say phase", () => {
    expect(readEvent({ type: "snapshot", records: [coding] })).toMatchObject({ records: [{ activity: "coding" }] });
    expect(readEvent({ type: "put", record: claimed })).toMatchObject({ record: { activity: "claimed" } });
    expect(readEvent({ type: "release", task: "t" })).toEqual({ type: "release", task: "t" });
  });
  test("the client reads list and put answers that only say phase, and sends phase on put", async () => {
    let sent: unknown;
    const fetcher = async (_url: string, init: RequestInit) => {
      if (init.method === "PUT") sent = JSON.parse(String(init.body));
      return Response.json(init.method === "GET" ? [coding] : claimed);
    };
    const client = createPresenceClient("http://x", "t", fetcher);
    expect(await client.list()).toMatchObject([{ activity: "coding" }]);
    expect(await client.put(input())).toMatchObject({ activity: "claimed" });
    expect(sent).toMatchObject({ activity: "coding", phase: "coding" });
  });
});
