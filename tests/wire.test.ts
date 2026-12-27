import { describe, expect, test } from "bun:test";
import { handlePresence } from "@/presence/router.ts";
import { RunnerRegistry } from "@/presence/runners.ts";
import { snapshotText } from "@/presence/sockets.ts";
import { PresenceStore } from "@/presence/store.ts";

describe("served records carry the activity", () => {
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
    expect(await put.json()).toMatchObject({ activity: "coding" });
    const refused = await call("PUT", "t-bob", { session: "s2", harness: "human" });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { holder: unknown }).holder).toMatchObject({ activity: "coding" });
    const list = await handlePresence(
      new Request("http://x/v1/presence", { headers: { authorization: "bearer t-ada" } }),
      deps,
    );
    expect(await list.json()).toMatchObject([{ activity: "coding" }]);
  });
  test("a snapshot", () => {
    const snapshot = JSON.parse(snapshotText(store)) as { records: unknown[] };
    expect(snapshot.records).toMatchObject([{ activity: "coding" }]);
  });
});
