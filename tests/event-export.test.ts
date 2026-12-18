import { expect, test } from "bun:test";
import { verifyExport } from "@/core/log/export.ts";
import { verifyRange } from "@/core/log/verify.ts";
import { EventLog } from "@/worker/event-log.ts";
import { type ExportDeps, handleExport } from "@/worker/export-route.ts";
import { exportHolders } from "@/worker/export-log.ts";
import { draft, NOW } from "./fixtures/event-draft.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const ORG = "acme";
const OWNER = `prof_${"1".repeat(8)}-1111-1111-1111-${"1".repeat(12)}`;
const ALICE = `prof_${"a".repeat(8)}-aaaa-aaaa-aaaa-${"a".repeat(12)}`;
const BOB = `prof_${"b".repeat(8)}-bbbb-bbbb-bbbb-${"b".repeat(12)}`;
const PEOPLE: Record<string, string> = { owner: OWNER, alice: ALICE, bob: BOB };

function setup() {
  const log = new EventLog(
    memorySql(),
    () => ORG,
    () => NOW,
  );
  const deps: ExportDeps = {
    org: () => ORG,
    log: () => log,
    profileOf: async (token) => PEOPLE[token],
    isOwner: async (token) => token === "owner",
    known: (id) => Object.values(PEOPLE).includes(id),
    now: () => NOW,
  };
  const call = (token: string | undefined, path: string, method = "GET") =>
    handleExport(
      new Request(`https://x/v1/events/export${path}`, {
        method,
        headers: token ? { authorization: `bearer ${token}` } : {},
      }),
      deps,
    );
  return { log, call };
}

const lines = async (response: Response) =>
  (await response.text())
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);

test("only a member holding export authorization may export, and an org owner is not one until granted", async () => {
  const { call } = setup();
  expect((await call(undefined, "")).status).toBe(401);
  expect((await call("nobody", "")).status).toBe(401);
  expect((await call("alice", "")).status).toBe(403);
  expect((await call("owner", "")).status).toBe(403);
  expect((await call("alice", `/grants/${ALICE}`, "PUT")).status).toBe(403);
  expect((await call("owner", `/grants/${BOB.replace("b", "c")}`, "PUT")).status).toBe(404);
  expect(await (await call("owner", `/grants/${ALICE}`, "PUT")).json()).toMatchObject({ changed: true });
  expect((await call("alice", "")).status).toBe(200);
  expect((await call("bob", "")).status).toBe(403);
});

test("grants and revocations are log events, and the holder set projects them", async () => {
  const { log, call } = setup();
  await call("owner", `/grants/${ALICE}`, "PUT");
  await call("owner", `/grants/${BOB}`, "PUT");
  expect(await (await call("owner", `/grants/${BOB}`, "PUT")).json()).toMatchObject({ changed: false });
  await call("owner", `/grants/${ALICE}`, "DELETE");
  expect([...exportHolders(log)]).toEqual([BOB]);
  expect(log.range(0, 10).map((event) => [event.kind, event.detail.member, event.actor.profile_id])).toEqual([
    ["export_authorization_granted", ALICE, OWNER],
    ["export_authorization_granted", BOB, OWNER],
    ["export_authorization_revoked", ALICE, OWNER],
  ]);
  expect((await call("alice", "")).status).toBe(403);
});

test("an authorized member gets exactly the range, the export is logged, and it verifies", async () => {
  const { log, call } = setup();
  await call("owner", `/grants/${ALICE}`, "PUT");
  for (let i = 0; i < 4; i++) log.append(draft());
  const response = await call("alice", "?after=1&limit=3");
  const [header, ...events] = await lines(response);
  expect(header).toMatchObject({ format: "wboard-event-export", org: ORG, from_seq: 2, to_seq: 4, exported_by: ALICE });
  expect(events.map((event) => event.seq)).toEqual([2, 3, 4]);
  const recorded = log.range(5, 10);
  expect(recorded.map((event) => [event.kind, event.detail])).toEqual([
    ["export_recorded", { from_seq: 2, to_seq: 4, count: 3 }],
  ]);
  expect(verifyExport(lines2(header!, events))).toEqual({ ok: true, count: 3 });
  const whole = await (await call("alice", "")).text();
  expect(verifyExport(whole)).toMatchObject({ ok: true });
  expect((await call("alice", "?after=999")).status).toBe(400);
  expect((await call("alice", "?limit=0")).status).toBe(400);
});

const lines2 = (header: object, events: object[]) => [header, ...events].map((line) => JSON.stringify(line)).join("\n");

test("verify refuses an empty or tail-cut export, a wrong first seq, and a seq below 1", async () => {
  const { log, call } = setup();
  await call("owner", `/grants/${ALICE}`, "PUT");
  for (let i = 0; i < 3; i++) log.append(draft());
  const [header, ...events] = await lines(await call("alice", "?after=0&limit=4"));
  expect(verifyExport(lines2(header!, events))).toEqual({ ok: true, count: 4 });
  expect(verifyExport(lines2(header!, []))).toMatchObject({ ok: false, brokenSeq: 1, why: "range" });
  expect(verifyExport(lines2(header!, events.slice(0, 2)))).toMatchObject({ ok: false, brokenSeq: 3, why: "range" });
  expect(verifyExport(lines2({ ...header, from_seq: 2 }, events))).toMatchObject({ ok: false, why: "range" });
  expect(verifyExport(lines2({ ...header, from_seq: 0, to_seq: 3 }, events))).toMatchObject({ ok: false });
  expect(verifyExport(lines2({ ...header, format: "other" }, events))).toMatchObject({ ok: false, why: "malformed" });
  expect(verifyExport("not json")).toMatchObject({ ok: false, why: "malformed" });
  // An empty page is fine when the header says it is empty.
  const empty = { ...header, from_seq: 5, to_seq: 4 };
  expect(verifyExport(lines2(empty, []))).toEqual({ ok: true, count: 0 });
  const forged = events.map((event, i) => (i === 1 ? { ...event, seq: 0 } : event));
  expect(verifyRange(forged as never, String(header!.anchor_prev_hash))).toMatchObject({ ok: false, why: "malformed" });
  expect(verifyRange([{ ...(events[0] as object), seq: 0 }] as never, "x")).toMatchObject({ why: "malformed" });
  expect(verifyExport(lines2(header!, [{ ...events[0], event_hash: "0" }, ...events.slice(1)]))).toMatchObject({
    ok: false,
    brokenSeq: 1,
    why: "event_hash",
  });
});
