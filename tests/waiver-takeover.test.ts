import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { GITHUB } from "@/core/scm/github.ts";
import { type SettlementWaiver, signWaiver, verifiedWaiver, waiverKey } from "@/core/seal/waiver.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import { ORG_HEADER } from "@/worker/route.ts";
import type { Tally } from "@/worker/verify-route.ts";
import { waiverWorld } from "./fixtures/waiver-world.ts";

const KEY = waiverKey("ef".repeat(32));
afterEach(() => mock.restore());

/** world is an ended run whose repository was `acme/app`, and a takeover of that name by another repository. */
async function world() {
  spyOn(console, "warn").mockImplementation(() => {});
  const w = await waiverWorld();
  const repos = new RepositoryRegistry(w.sql, () => 100);
  let at = 0;
  const seen = (id: string, name: string, runId: string) =>
    repos.record({ provider: GITHUB, id, name, askedName: name, runId, readAt: ++at, providerCreatedAt: 1 });
  const mine = seen("1", "acme/app", w.record.id);
  const takeover = () => {
    seen("1", "acme/web", "other_1");
    seen("2", "acme/app", "other_2");
  };
  return { ...w, mine, takeover };
}

type World = Awaited<ReturnType<typeof world>>;

/** withdrawn withdraws the waiver and checks that it and its withdrawal verify with every other record. */
async function withdrawn(w: World, waiver: SettlementWaiver) {
  expect((await w.send("withdraw-waiver", { body: { waiverId: waiver.id } })).status).toBe(200);
  const url = "https://presence.internal/v1/events/verify";
  const headers = { [ORG_HEADER]: "acme", authorization: "Bearer owner" };
  spyOn(globalThis, "fetch").mockImplementation((async () =>
    Response.json({ role: "admin", state: "active" })) as unknown as typeof fetch);
  const answer = await w.object.fetch(new Request(url, { headers }));
  const { types } = (await answer.json()) as { types: Record<string, Tally> };
  expect([types.waivers!.failed, types.withdrawals!.verified, types.withdrawals!.failed]).toEqual([0, 1, 0]);
}

describe("a waiver of a run whose name another repository took (#250)", () => {
  test("taken before it is signed, it holds no reference, and can be withdrawn", async () => {
    const w = await world();
    w.takeover();
    const { status, body } = await w.sign();
    expect([status, body.scopeRefs]).toEqual([200, undefined]);
    expect(verifiedWaiver(KEY, body)).toBe(true);
    await withdrawn(w, body);
  });

  test("taken between signing and storing, it is signed again without one, and stored", async () => {
    const w = await world();
    const first = (await w.sign()).body;
    expect(first.scopeRefs).toEqual([w.mine]);
    const { signature: _old, ...unsigned } = first;
    const id = "waiver_00000000-0000-4000-8000-000000000009";
    const sent = signWaiver(KEY, { ...unsigned, id, why: "because", whySalt: "s".repeat(32) });
    w.takeover();
    const headers = { [ORG_HEADER]: "acme" };
    const url = "https://presence.internal/internal/waivers/";
    const post = new Request(url, { method: "POST", headers, body: JSON.stringify(sent) });
    const response = await w.object.fetch(post);
    const stored = (await response.json()) as SettlementWaiver;
    expect([response.status, stored.id, stored.scopeRefs]).toEqual([200, id, undefined]);
    expect(verifiedWaiver(KEY, stored)).toBe(true);
    expect(w.rows().map((row) => row.id)).toContain(id);
    await withdrawn(w, stored);
  });
});
