import { describe, expect, test } from "bun:test";
import type { CardReview } from "@/backend/review-policy/card.ts";
import { buildBoard, type Card } from "@/core/board.ts";
import type { Projected } from "@/core/log/inputs.ts";
import type { Task } from "@/core/task.ts";
import { cardRecord } from "@/core/verdict/card-record.ts";
import { handleRuns, RUNS_PATH } from "@/worker/runs-route.ts";
import { CREDENTIALS, MERGING } from "./fixtures/review-acting.ts";
import { PR, TASK } from "./fixtures/review-world.ts";
import { AT_NEW_HEAD, NEW_HEAD, ready } from "./fixtures/verdict-gate-world.ts";
import { waiverPage } from "./fixtures/waiver-card.ts";
import type { Node } from "./fixtures/waiver-dom.ts";

/** carried is a rebased pull request the gate carried its verdict over, then left to a person: auto-merge is off. */
async function carried() {
  const r = await ready({}, { policy: { ...MERGING, autoMerge: false }, ...CREDENTIALS });
  r.gh.options.pull = AT_NEW_HEAD;
  await r.tick();
  const recordFor = (task: string, pull: string) => {
    const found = r.verdicts.latest(task, pull);
    return found && cardRecord(found, false);
  };
  const request = new Request(`https://presence.internal${RUNS_PATH}?reviews`);
  const response = await handleRuns(request, r.store, undefined, undefined, undefined, recordFor);
  const { data } = (await response.json()) as Projected<Record<string, CardReview>>;
  /** shown is the card's review on a board whose pull request is at `head`. */
  const shown = (head: string) => {
    const task = { id: TASK, repo: "acme/app", number: 7, title: "t", updatedAt: "", assignees: [], labels: [] };
    const board = buildBoard(
      [{ ...task, pull: { url: PR, head } } as unknown as Task],
      new Map(),
      new Map(),
      new Map(Object.entries(data)),
    );
    return board.flatMap((column) => column.cards as Card[])[0]!.review!;
  };
  return { review: data[TASK]!, shown };
}

describe("a carried verdict on the card (#326)", () => {
  test("still needs a person at the head it was carried to, and shows as updated after a later commit", async () => {
    const { shown } = await carried();
    expect(shown(NEW_HEAD)).toMatchObject({
      status: "needs-you",
      reason: expect.stringContaining("auto-merge is off"),
    });
    expect(shown("9".repeat(40))).toMatchObject({ status: "updated", reason: "new commits since the review" });
  });
});

/** line is the review line as the page draws it. */
const line = (status: string, record: object) => {
  const review = { round: 1, status, reason: "why", record: { status: "pass", grade: 2, producer: "p", ...record } };
  return waiverPage(() => new Response()).reviewLine(review).textContent;
};

describe("the page's rendered marks (#326)", () => {
  test("stale says why only where the card does not already show the reason", () => {
    expect(line("updated", { stale: "the patch moved" })).toContain("stale: the patch moved");
    const asked = line("needs-you", { stale: "the patch moved" });
    expect(asked).toContain("· stale");
    expect(asked).not.toContain("the patch moved");
    expect(line("updated", {})).not.toContain("stale");
  });

  test("carried and unknown family show only when the record says so", () => {
    const marked = line("merged", { carriedFrom: "ccccccc", sameFamily: "unknown" });
    expect(marked).toContain("carried from ccccccc, same patch");
    expect(marked).toContain("model family unknown");
    const plain = line("merged", { sameFamily: false });
    expect(plain).not.toContain("carried");
    expect(plain).not.toContain("family");
  });
});

describe("what the card says a verdict was given on, and what it cost (#140)", () => {
  const bound = {
    head: "1234567890abcdef",
    base: "fedcba0987654321",
    diff: "wbdiff-v1:sha256:aaaabbbbccccdddd",
    definition: "sha256:0000111122223333",
  };

  const review = (shown: object) => ({
    round: 1,
    status: "merged",
    record: { status: "pass", grade: 2, producer: "p", bound: shown },
  });
  /** columns is a board of one card per task, each with a verdict given on `shown`. */
  const columns = (shown: object, ...tasks: string[]) => [
    {
      name: "review",
      cards: tasks.map((id) => ({
        task: { id, title: "t", url: "u", assignees: [] },
        column: "review",
        review: review(shown),
      })),
    },
  ];

  test("each value shows shortened, and in full as text once opened (#531)", () => {
    const drawn = waiverPage(() => new Response()).reviewLine(review(bound));
    const details = drawn.querySelectorAll("details")[0]!;
    expect(details.find("summary").textContent).toBe(
      "Judged on head commit 1234567, base commit fedcba0, diff aaaabbb, agent definition 0000111",
    );
    for (const full of Object.values(bound)) expect(details.textContent).toContain(full);
  });

  test("a value the verdict has none of says so, short and in full", () => {
    const drawn = line("merged", { bound: { ...bound, diff: null, definition: null } });
    expect(drawn).toContain("diff not recorded, agent definition not recorded");
    expect(drawn).toContain("diff hash: not recorded");
    expect(drawn).toContain("agent definition hash: not recorded");
  });

  test("a refresh keeps an opened line open and focused, on its own card only (#531)", () => {
    const page = waiverPage(() => new Response());
    const drawn = () => page.board.querySelectorAll("details") as (Node & { open?: boolean })[];
    page.render(columns(bound, "acme/app#7", "acme/app#8"));
    drawn()[0]!.open = true;
    drawn()[0]!.find("summary").focus();
    page.render(columns(bound, "acme/app#7", "acme/app#8"));
    expect(drawn().map((d) => Boolean(d.open))).toEqual([true, false]);
    expect(page.focus.node).toBe(drawn()[0]!.find("summary"));
    // A verdict given on something else is a new line, closed.
    page.render(columns({ ...bound, head: "9".repeat(40) }, "acme/app#7"));
    expect(drawn().map((d) => Boolean(d.open))).toEqual([false]);
    // It replaced the old line, which is let go: the earlier values again draw a closed one.
    page.render(columns(bound, "acme/app#7"));
    expect(drawn().map((d) => Boolean(d.open))).toEqual([false]);
  });

  test("two off-board runs of one task each keep their own opened line (#531)", () => {
    const page = waiverPage(() => new Response());
    const rows = ["run_1", "run_2"].map((runId, i) => ({
      task: "acme/app#7",
      url: "u",
      note: "n",
      review: { ...review({ ...bound, head: String(i).repeat(40) }), runId },
    }));
    const drawn = () => page.section.querySelectorAll("details") as (Node & { open?: boolean })[];
    page.render([], false, rows);
    drawn()[0]!.open = true;
    page.render([], false, rows);
    expect(drawn().map((d) => Boolean(d.open))).toEqual([true, false]);
  });

  test("the card shows the spend, with the verdict's grade and producer", () => {
    const review = { round: 1, status: "merged", record: { status: "pass", grade: 2, producer: "reviewer:x" } };
    const spend = { cents: 120, sessions: [] };
    const task = { id: "acme/app#7", title: "t", url: "u", assignees: [] };
    const page = waiverPage(() => new Response(), "/signout", true);
    const text = page.card({ task, column: "done", review, spend }).textContent;
    expect(text).toContain("$1.20 · 0 runs");
    expect(text).toContain("grade 2, by reviewer:x");
  });
});
