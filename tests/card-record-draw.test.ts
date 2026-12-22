import { describe, expect, test } from "bun:test";
import type { CardReview } from "@/backend/review-policy/card.ts";
import { buildBoard } from "@/core/board.ts";
import type { DelegationStore } from "@/worker/delegations.ts";
import { EventLog } from "@/worker/event-log.ts";
import { runsAt } from "@/worker/seal-route.ts";
import { RunStore } from "@/worker/runs.ts";
import { APP, item, WEB, world } from "./fixtures/card-world.ts";
import { waiverPage } from "./fixtures/waiver-card.ts";

const draw = (tasks: ReturnType<typeof item>[], reviews: ReadonlyMap<string, CardReview>) => {
  const page = waiverPage(() => Response.json({}));
  page.render(buildBoard(tasks, new Map(), new Map(), reviews), true);
  return page.board.querySelectorAll(".card").map((card) => card.textContent);
};

describe("a card's verdict record on the page (#428)", () => {
  test("a board whose latest entry is a fixer's run draws from the Worker's own answer", async () => {
    const w = world();
    const fixes = { reviewer: "ws_r", round: 1, pullRequest: "https://github.com/acme/app/pull/9" } as never;
    w.run("ws_f", { state: "running", fixes });
    const log = new EventLog(w.sql, () => "acme");
    const storage = { sql: w.sql, kv: { get: () => undefined, put() {}, delete: () => false, list: () => [] } };
    const request = new Request("https://p/internal/runs/?reviews");
    const delegations = undefined as unknown as DelegationStore;
    const answer = await runsAt(request, new RunStore(w.sql), log, delegations, storage);
    const { data } = (await answer.json()) as { data: Record<string, CardReview> };
    expect(data[APP]).not.toHaveProperty("record");
    expect(draw([item(APP)], new Map(Object.entries(data)))[0]).toContain("review round 1: fixing");
  });

  test("a record the page cannot read leaves out that card's line, and the rest of the board draws", () => {
    const review = { pullRequest: "p", round: 1, status: "merged", pilot: "ada" } as const;
    const bad = { ...review, record: {} } as unknown as CardReview;
    const logged = console.error;
    console.error = () => {};
    try {
      const cards = draw(
        [item(APP), item(WEB)],
        new Map([
          [APP, bad],
          [WEB, review],
        ]),
      );
      expect(cards).toHaveLength(2);
      expect(cards.filter((card) => card.includes("review round 1"))).toHaveLength(1);
    } finally {
      console.error = logged;
    }
  });
});
