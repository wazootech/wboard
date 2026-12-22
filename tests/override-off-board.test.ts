import { describe, expect, test } from "bun:test";
import type { CardReview } from "@/backend/review-policy/card.ts";
import { buildBoard } from "@/core/board.ts";
import type { Task } from "@/core/task.ts";
import { hostedBoard } from "@/hosted/board.ts";
import { cardReviews, MOVED_NOTE, OFF_BOARD_MAX, offBoard, offBoardOf } from "@/hosted/off-board.ts";
import type { BoardView } from "@/web/server.ts";
import { ORG_HEADER } from "@/worker/route.ts";
import { saveRun } from "@/worker/run-tables.ts";
import { overrideWorld, said } from "./fixtures/override-world.ts";
import { CSRF, HEAD, MERGE_SHA, waiverWorld } from "./fixtures/waiver-world.ts";
import { waiverPage } from "./fixtures/waiver-card.ts";

const identity = await (await waiverWorld()).gateIdentity();
const task = (state: Task["state"], id = "acme/app#7"): Task => ({
  id,
  kind: "issue",
  repo: "acme/app",
  number: 7,
  title: "t",
  url: "https://github.com/acme/app/issues/7",
  state,
  assignees: [],
  labels: [],
  updatedAt: "2026-01-01",
});

/** board is the hosted board of one person over a real object whose review the gate has just decided. */
async function board() {
  const record = { headSha: HEAD, patchIdentity: identity };
  const w = await overrideWorld("human", {}, [record], { verdictId: "vd_0" });
  const run = (await w.internal.get(w.record.id))!;
  saveRun(w.sql, { ...run, startedAt: Date.now() }, false);
  // The board's config is cached by org for a minute across tests, so this board is asked for under its own name.
  const presence = {
    fetch: (request: Request) => {
      request.headers.set(ORG_HEADER, "acme");
      return new URL(request.url).pathname.startsWith("/internal/") ? w.object.fetch(request) : Response.json([]);
    },
  };
  const github = ((url: string, init?: RequestInit) =>
    w.githubFetch(String(url).replace("/repos/off-board/", "/repos/acme/"), init)) as typeof fetch;
  /** view is what the person of an account is streamed, for the tasks GitHub gave them. */
  const view = async (userId: number | undefined, tasks: Task[] = [], done = true) => {
    // A partial view is followed by the whole one, as on a cold load; the first is what is asked for.
    const snapshots = done ? [true] : [false, true];
    const lines = snapshots.map((whole) => `${JSON.stringify({ tasks, readAt: 1, done: whole })}\n`).join("");
    const session = { login: "ada", userId, accessToken: `gh-${userId}`, csrf: CSRF };
    const deps = { org: "off-board", session, presence, board: { fetch: async () => new Response(lines) } };
    const views: BoardView[] = [];
    await hostedBoard({ ...deps, fetch: github } as Parameters<typeof hostedBoard>[0]).stream!((v) => views.push(v));
    return views[0]!;
  };
  return { ...w, view };
}

describe("decisions whose work item has no card", () => {
  test("the person the run acted for is sent it, and no other member gets any of it", async () => {
    const w = await board();
    const mine = await w.view(42);
    // Nothing else is sent, above all not the gate's reason, which can name a file of a private repository.
    expect(mine.offBoard).toStrictEqual([
      {
        task: "acme/app#7",
        url: "https://github.com/acme/app/issues/7",
        review: { override: w.record.id, head: HEAD },
      },
    ]);
    // The login is the same, so only the account ID tells them apart.
    for (const other of [43, undefined]) {
      const theirs = await w.view(other);
      expect(theirs.offBoard).toEqual([]);
      expect(JSON.stringify(theirs)).not.toContain("acme/app");
    }
  });

  test("it is listed only where no shown card has it, and cards never say whom a run acted for", async () => {
    const w = await board();
    const onBoard = await w.view(42, [task("open")]);
    expect(onBoard.offBoard).toEqual([]);
    expect(onBoard.columns.flatMap((c) => c.cards)[0]!.review?.override).toBe(w.record.id);
    expect(JSON.stringify(onBoard)).not.toContain("overrideFor");
    expect((await w.view(42, [task("closed")])).offBoard).toHaveLength(1);
  });

  test("a partial view says nothing of the list, and neither does a failed read of the reviews", async () => {
    const w = await board();
    expect(await w.view(42, [], false)).not.toHaveProperty("offBoard");
    const answer = w.object.fetch.bind(w.object);
    w.object.fetch = async (request: Request) =>
      request.url.endsWith("?reviews") ? new Response("no", { status: 500 }) : answer(request);
    expect(await w.view(42)).not.toHaveProperty("offBoard");
  });

  test("recorded after the merge, it is dropped; recorded before it, it stays", async () => {
    const w = await board();
    await w.send("override-gate");
    expect((await w.view(42)).offBoard).toHaveLength(1);
    Object.assign(w.gh, { merged: true, pullState: "closed" });
    const shown = (await w.send("gate-override")).body;
    await w.send("override-gate", { body: said(shown, { mergeSha: MERGE_SHA }) });
    expect((await w.view(42)).offBoard).toEqual([]);
  });

  test("another person's record after the merge does not drop it", async () => {
    const w = await board();
    Object.assign(w.gh, { merged: true, pullState: "closed" });
    const shown = (await w.send("gate-override")).body;
    w.person(43);
    w.gh.userId = 43;
    const body = said(shown, { mergeSha: MERGE_SHA });
    expect((await w.send("override-gate", { body, cookie: await w.cookie(43) })).status).toBe(200);
    expect((await w.view(42)).offBoard).toHaveLength(1);
  });
});

test("the list is bounded, newest first", () => {
  const reviews = new Map<string, CardReview>(
    Array.from({ length: OFF_BOARD_MAX + 2 }, (_, i) => [
      `acme/app#${i + 1}`,
      { pullRequest: "", round: 1, status: "merged", pilot: "ada", override: "ws", overrideFor: { userId: 42, at: i } },
    ]),
  );
  const listed = offBoardOf(reviews, buildBoard([]), 42);
  expect(listed).toHaveLength(OFF_BOARD_MAX);
  expect(listed.map((item) => item.task).slice(0, 2)).toEqual(["acme/app#12", "acme/app#11"]);
  expect([...cardReviews(reviews).values()][0]).not.toHaveProperty("overrideFor");
  // A viewer with no account ID matches nothing, not even a review that names nobody.
  expect(offBoardOf(cardReviews(reviews), buildBoard([]), undefined)).toEqual([]);
});

describe("records their card no longer shows (#250)", () => {
  const spent = { cents: 5, sessions: [] };
  const review = { pullRequest: "p", round: 1, status: "needs-you", pilot: "ada", override: "ws_r" } as CardReview;
  const reads = {
    spend: { moved: [{ task: "acme/app#7", value: spent }] },
    reviews: {
      data: new Map(),
      moved: [{ task: "acme/app#7", value: { ...review, overrideFor: { userId: 42, at: 1 } } }],
    },
    evidence: { moved: [] },
  };
  const columns = (...ids: string[]) =>
    buildBoard(
      ids.map((id) => task("open", id)),
      new Map(),
    );

  test("they are listed with a note where the viewer's board has that name, and say whom no run acted for", () => {
    const items = offBoard(reads, columns("acme/app#7"), 42);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ task: "acme/app#7", note: MOVED_NOTE, spend: spent, review: { round: 1 } });
    expect(JSON.stringify(items)).not.toContain("overrideFor");
  });

  test("a viewer without that name is sent nothing, apart from their own decision to override", () => {
    expect(offBoard(reads, columns("acme/other#1"), 43)).toEqual([]);
    expect(offBoard(reads, columns(), 42)).toEqual([
      { task: "acme/app#7", url: "https://github.com/acme/app/issues/7", review: { override: "ws_r" } },
    ] as never);
  });

  test("what another shown card says is not listed again", () => {
    const moved = { spend: { moved: [{ task: "acme/app#7", on: "acme/web#7", value: spent }] } };
    const both = { ...reads, ...moved, reviews: { data: new Map(), moved: [] } };
    expect(offBoard(both, columns("acme/app#7", "acme/web#7"), 42)).toEqual([]);
    expect(offBoard(both, columns("acme/app#7"), 42)).toHaveLength(1);
  });

  test("a decision that moved to a name with no card is offered once", () => {
    const value = { ...review, overrideFor: { userId: 42, at: 1 } };
    const data = new Map([["acme/web#7", value]]);
    const moved = [{ task: "acme/app#7", on: "acme/web#7", value }];
    const items = offBoard({ ...reads, reviews: { data, moved } }, columns("acme/app#7"), 42);
    expect(items.map((item) => item.task)).toEqual(["acme/app#7"]);
  });

  test("the page draws them under a heading of their own, with the note", () => {
    const page = waiverPage(() => Response.json({}));
    page.render([], true, offBoard(reads, columns("acme/app#7"), 42));
    expect(page.section.textContent).toContain("Not on a card");
    expect(page.section.textContent).toContain(MOVED_NOTE);
    expect(page.section.textContent).toContain("review round 1");
  });
});
