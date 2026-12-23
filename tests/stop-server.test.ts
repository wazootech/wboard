import { expect, test } from "bun:test";
import type { BackendAdapter } from "@/backend/contract.ts";
import { hostMeta } from "@/backend/host-adapter.ts";
import type { Delegation } from "@/core/delegation/types.ts";
import type { RunRecord } from "@/core/run.ts";
import { stopLiveRuns } from "@/hosted/stop-runs.ts";
import { readStoppable, withStops } from "@/hosted/stoppable.ts";
import { HostLinkError } from "@/worker/host-link.ts";
import { leaseRefusal } from "@/worker/lease-refusal.ts";
import { liveRefusal } from "@/worker/reserve.ts";
import type { Internal } from "@/worker/internal.ts";
import type { PresenceStub } from "@/worker/route.ts";
import { session } from "./fixtures/run-world.ts";

const mine = session({ id: "ws_1", delegation: "dlg_1", state: "running" });
const theirs = session({ id: "ws_2", task: "acme/app#8", userId: 7, pilot: "bob", delegation: "dlg_2" });
const hosted = { ...theirs, meta: hostMeta({ login: "bob", machine: "desk", harness: "claude" }) };

/** stoppable is what the account `userId`, with `role` in the org, may stop. */
async function stoppable(userId: number | undefined, role = "member", retracted = false) {
  const presence = {
    fetch: async (request: Request) =>
      request.url.includes("/runs/")
        ? Response.json([mine, hosted])
        : Response.json(retracted ? { retracted: { at: 1 } } : {}),
  } as unknown as PresenceStub;
  const fetch = async () => Response.json({ role, state: "active" });
  return readStoppable({ org: "acme", presence, session: { userId, accessToken: "t" }, fetch });
}

test("only whoever started a run and org owners are sent its Stop", async () => {
  expect([...(await stoppable(42)).keys()]).toEqual(["acme/app#7"]);
  expect([...(await stoppable(99)).keys()]).toEqual([]);
  expect([...(await stoppable(undefined, "admin")).keys()]).toEqual([]);
  const owner = await stoppable(99, "admin", true);
  expect(owner.get("acme/app#8")).toEqual({ delegation: "dlg_2", runs: 1, host: "desk", stopping: true });
  const card = { task: { id: "Acme/App#7" }, column: "pr" as const };
  const columns = withStops([{ name: "pr", cards: [card as never] }], await stoppable(42));
  expect(columns[0]!.cards[0]!.stop).toEqual({ delegation: "dlg_1", runs: 1 });
});

/** unstopped retracts a delegation with one live run whose stop does `stop`. */
async function unstopped(run: Partial<RunRecord>, stop: () => Promise<void>, configured = true) {
  const record = session({ delegation: "dlg_1", nativeId: "n_1", state: "running", adapter: "a", ...run });
  const internal = {
    forTask: async () => [record],
    update: async () => undefined,
    recordSpend: async () => {},
    lease: async () => true,
  } as unknown as Internal;
  const adapters = configured ? [{ id: "a", stop } as unknown as BackendAdapter] : [];
  const d = { id: "dlg_1", granted: { workItem: record.task } } as unknown as Delegation;
  return (await stopLiveRuns(adapters, internal, d)).unstopped;
}

test("a retraction says why a run is still live, without a backend's error text", async () => {
  expect(await unstopped({}, async () => {})).toEqual([]);
  const offline = "the host desk is offline and has not confirmed the stop; it is told to stop when it reconnects";
  const away = () => Promise.reject(new HostLinkError(offline, 409));
  expect(await unstopped({}, away)).toEqual([offline]);
  const broken = () => Promise.reject(new Error("org_123 is rate limited"));
  expect(await unstopped({}, broken)).toEqual(["the stop failed, and wboard tries again"]);
  expect(await unstopped({ nativeId: "" }, broken)).toEqual([
    "it is still starting, and is stopped once it has started",
  ]);
  expect(await unstopped({}, broken, false)).toEqual(["no backend configured here can stop it"]);
});

test("a refused Start points at Stop on the card, and a legacy run keeps the old way", () => {
  const live = { ...mine, kind: "local" as const };
  expect(liveRefusal("acme/app#7", live)).toContain("can use Stop on its card");
  const lease = { task: "acme/app#7", login: "ada", session: "ws_1", expiresAt: 0 };
  const refusal = (run: RunRecord) => leaseRefusal([lease as never], { task: "acme/app#7", pilot: "ada" }, () => run);
  expect(refusal(live)).toContain("can use Stop on its card");
  expect(refusal({ ...live, delegation: undefined })).toContain("stop its process on its host");
});
