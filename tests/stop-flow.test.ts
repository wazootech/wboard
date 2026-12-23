import { expect, test } from "bun:test";
import { hostedBoard } from "@/hosted/board.ts";
import { cloudStart } from "@/hosted/cloud-start.ts";
import { stopLiveRuns } from "@/hosted/stop-runs.ts";
import { readStoppable } from "@/hosted/stoppable.ts";
import type { BackendAdapter } from "@/backend/contract.ts";
import type { Delegation } from "@/core/delegation/types.ts";
import type { BoardView } from "@/web/server.ts";
import { HostLinkError } from "@/worker/host-link.ts";
import { claimOf, leaseRefusal } from "@/worker/lease-refusal.ts";
import type { Internal } from "@/worker/internal.ts";
import { liveRefusal } from "@/worker/reserve.ts";
import type { PresenceStub } from "@/worker/route.ts";
import { ADA } from "./fixtures/delegation-fixture.ts";
import { session } from "./fixtures/run-world.ts";
import { startWorld } from "./fixtures/start-world.ts";

const TASK = "acme/app#7";
const MODEL = "claude-sonnet-5-5";

test("a Start right after a Stop starts a new run, once, and waits while the old one has not ended", async () => {
  const { deps, store, delegations } = startWorld();
  await cloudStart(deps, TASK, MODEL);
  const first = store.forTask(TASK)[0]!;
  delegations.retract(first.delegation!, ADA, "stopped from the board");
  await expect(cloudStart(deps, TASK, MODEL)).rejects.toThrow(`still trying to stop run ${first.id}`);
  store.update(first.id, {
    move: { state: "stopped", endedBy: "stop", reason: "retraction" },
  });
  await cloudStart(deps, TASK, MODEL);
  await cloudStart(deps, TASK, MODEL);
  const runs = store.forTask(TASK);
  expect(runs).toHaveLength(2);
  expect(runs[1]!.delegation).not.toBe(first.delegation);
});

test("a second retraction says the approval is already withdrawn", async () => {
  const { deps, store, delegations } = startWorld();
  await cloudStart(deps, TASK, MODEL);
  const id = store.forTask(TASK)[0]!.delegation!;
  delegations.retract(id, ADA, "once");
  expect(() => delegations.retract(id, ADA, "twice")).toThrow(/^approval already withdrawn/);
});

test("a retraction counts the runs it ended, none when nothing was live", async () => {
  const run = session({
    delegation: "dlg_1",
    nativeId: "n_1",
    state: "running",
    adapter: "a",
  });
  const done = { ...run, state: "completed" as const };
  const count = async (record: typeof run | typeof done, stop: () => Promise<void>) => {
    const internal = {
      forTask: async () => [record],
      update: async () => undefined,
      recordSpend: async () => {},
      lease: async () => true,
    } as unknown as Internal;
    const d = {
      id: "dlg_1",
      granted: { workItem: record.task },
    } as unknown as Delegation;
    return stopLiveRuns([{ id: "a", stop } as unknown as BackendAdapter], internal, d);
  };
  expect(await count(run, async () => {})).toEqual({ ended: 1, unstopped: [] });
  expect(await count(done, async () => {})).toEqual({
    ended: 0,
    unstopped: [],
  });
  // Only a host link's offline answer is wboard's own to show.
  const broke = () => Promise.reject(new HostLinkError("POST hr_1/stop: HTTP 500", 500));
  expect(await count(run, broke)).toEqual({
    ended: 0,
    unstopped: ["the stop failed, and wboard tries again"],
  });
});

const mine = session({ id: "ws_1", delegation: "dlg_1", state: "running" });

/** presenceOf answers the reads of a Stop: the live runs, and which delegations are retracted. */
function presenceOf(live: () => unknown[], retracted: string[] = []): PresenceStub {
  return {
    fetch: async (request: Request) => {
      if (request.url.includes("/runs/?live")) return Response.json(live());
      if (request.url.includes("/delegations/"))
        return Response.json(retracted.some((id) => request.url.endsWith(id)) ? { retracted: { at: 1 } } : {});
      return Response.json([]);
    },
  } as unknown as PresenceStub;
}

const viewer = (presence: PresenceStub, fetch = async () => Response.json({ role: "member", state: "active" })) => ({
  org: "acme",
  presence,
  session: { userId: 42, accessToken: "t" },
  fetch,
});

test("a legacy run has no Stop, and a delegation not yet stopping comes before one that is", async () => {
  const legacy = { ...mine, delegation: undefined };
  expect((await readStoppable(viewer(presenceOf(() => [legacy])))).size).toBe(0);
  const second = { ...mine, id: "ws_2", delegation: "dlg_2" };
  for (const live of [
    [mine, second],
    [second, mine],
  ]) {
    const stops = await readStoppable(viewer(presenceOf(() => live, ["dlg_1"])));
    expect(stops.get("acme/app#7")).toMatchObject({ delegation: "dlg_2" });
  }
});

test("an owner check that fails keeps your own Stop, and a failed read shows none rather than no board", async () => {
  const theirs = {
    ...mine,
    id: "ws_3",
    task: "acme/app#8",
    userId: 7,
    delegation: "dlg_3",
  };
  const down = () => Promise.reject(new Error("GitHub is down"));
  const stops = await readStoppable(
    viewer(
      presenceOf(() => [mine, theirs]),
      down,
    ),
  );
  expect([...stops.keys()]).toEqual(["acme/app#7"]);
  const broken = presenceOf(() => {
    throw new Error("storage");
  });
  expect((await readStoppable(viewer(broken))).size).toBe(0);
});

test("the hosted board puts a Stop on the card of a live run", async () => {
  const task = {
    id: TASK,
    url: "https://github.com/acme/app/issues/7",
    title: "t",
    assignees: [],
  };
  const lines = `${JSON.stringify({ tasks: [task], readAt: 1, done: true })}\n`;
  const fetch = async (input: unknown) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("contents/wboard.yml")) return new Response("sources:\n  - search: org:acme is:open\n");
    return url.includes("contents") ? new Response("", { status: 404 }) : Response.json({ login: "ada" });
  };
  const deps = {
    // Its own org: the board config is cached by org, across tests.
    org: "stop-card",
    session: {
      login: "ada",
      userId: 42,
      accessToken: "t",
      csrf: "c",
      expiresAt: 0,
    },
    presence: presenceOf(() => [mine]),
    board: { fetch: async () => new Response(lines) },
    fetch,
  };
  const views: BoardView[] = [];
  await hostedBoard(deps as unknown as Parameters<typeof hostedBoard>[0]).stream!((view) => views.push(view));
  const cards = views.at(-1)!.columns.flatMap((column) => column.cards);
  expect(cards[0]!.stop).toEqual({ delegation: "dlg_1", runs: 1 });
});

test("a refusal for a run under another name points at where it runs, not at a Stop the card lacks", () => {
  const old = { ...mine, task: "acme/old#7", kind: "local" as const };
  expect(liveRefusal(TASK, old, "run", true)).toContain("stop its process on its host");
  expect(liveRefusal(TASK, old, "run", true)).not.toContain("on its card");
  const lease = {
    task: old.task,
    login: "ada",
    session: old.id,
    expiresAt: 0,
    elsewhere: true,
  };
  const said = leaseRefusal([lease as never], { task: old.task, pilot: "bob" }, () => old);
  expect(said).toContain("stop its process on its host");
});

test("a claim says when its card is under another name of the repository", () => {
  const lease = { task: "acme/old#7", session: "ws_1", login: "ada", expiresAt: 0 } as never;
  expect(claimOf(lease, TASK).elsewhere).toBe(true);
  expect(claimOf(lease, "Acme/Old#7").elsewhere).toBe(false);
});
