import { describe, expect, test } from "bun:test";
import type { CardReview } from "@/backend/review-policy/card.ts";
import { buildBoard } from "@/core/board.ts";
import { placeReads } from "@/hosted/card-place.ts";
import type { Part } from "@/worker/placed.ts";
import { APP, item, WEB } from "./fixtures/card-world.ts";

const key = (id: string) => JSON.stringify(["github", "github.com", id]);
const review = (runId: string, over: Partial<CardReview> = {}): CardReview => ({
  pullRequest: "p",
  round: 1,
  status: "merged",
  pilot: "ada",
  runId,
  ...over,
});
const part = (task: string, repo: string, at: number, value: CardReview): Part<CardReview> => ({
  task,
  repo: `repo_${repo}`,
  keys: [key(repo)],
  at,
  value,
});

/** placed puts reviews on a board where `acme/web` is repository 1 and `acme/app` is repository 2. */
function placed(data: [string, CardReview][], at: Record<string, number>, parts: Part<CardReview>[]) {
  const columns = buildBoard([item(WEB, "1"), item(APP, "2")]);
  const none = { data: new Map() };
  const reviews = { data: new Map(data), at, parts };
  return placeReads({ spend: none, evidence: none, reviews }, columns).reviews;
}

const own = review("own");
const moved = review("moved");

describe("which run a card shows after a rename (#250)", () => {
  test.each([5, 6])("a moved run started at %s replaces the card's own from 5", (at) => {
    const result = placed([[WEB, own]], { [WEB]: 5 }, [part(APP, "1", at, moved)]);
    expect(result.data.get(WEB)?.runId).toBe("moved");
    expect(result.displaced).toEqual([{ task: WEB, value: own }]);
  });

  const objection = review("moved", { status: "needs-you" });
  const offer = review("moved", { status: "reviewing", override: "moved" });
  const held = (parts: Part<CardReview>[], value = objection) =>
    placed([[WEB, own]], { [WEB]: 5 }, [part(APP, "1", 1, value), ...parts]).data.get(WEB)?.runId;

  test.each([
    ["an objection", objection],
    ["an override offer", offer],
  ])("an older moved run with %s stays over a newer unproven one", (_, value) => {
    expect(held([], value)).toBe("moved");
  });

  test("it gives way only to a newer run proven to be its repository's, under this card's name", () => {
    expect(held([part(WEB, "1", 5, own)])).toBe("own");
    expect(held([part("acme/app#8", "1", 5, own)])).toBe("moved");
    expect(held([part(WEB, "3", 5, own)])).toBe("moved");
    expect(held([part(WEB, "1", 4, review("earlier"))])).toBe("moved");
  });

  test("a name shows only its own repository's proven run once the run it showed has left", () => {
    const [left, theirs] = [review("left"), review("theirs", { status: "needs-you" })];
    const result = placed([[APP, left]], { [APP]: 9 }, [part(APP, "1", 9, left), part(APP, "2", 2, theirs)]);
    expect(result.data.get(APP)?.runId).toBe("theirs");
  });

  test.each([
    ["a run with no row", []],
    ["a third repository's run", [part(APP, "3", 2, review("third"))]],
  ])("it never brings back an older record of %s", (_, others) => {
    const left = review("left");
    const result = placed([[APP, left]], { [APP]: 9 }, [part(APP, "1", 9, left), ...others]);
    expect(result.data.has(APP)).toBe(false);
  });

  test("a moved review names its pull request as its card's repository does, and turns updated on a push", () => {
    const pull = {
      number: 9,
      url: "https://github.com/acme/web/pull/9",
      state: "open",
      draft: false,
      head: "b",
    } as const;
    const columns = buildBoard([item(WEB, "1", "open", pull)]);
    const value = review("moved", {
      status: "needs-you",
      head: "a",
      pullRequest: "https://github.com/acme/app/pull/9",
    });
    const older = { ...value, runId: "older" };
    const parts = [
      part(APP, "1", 2, value),
      part("acme/old#7", "1", 1, { ...older, pullRequest: "https://github.com/acme/old/pull/9" }),
    ];
    const reviews = { data: new Map([[APP, value]]), at: { [APP]: 2 }, parts };
    const none = { data: new Map() };
    const result = placeReads({ spend: none, evidence: none, reviews }, columns).reviews;
    expect(
      buildBoard([item(WEB, "1", "open", pull)], undefined, undefined, result.data).flatMap((c) => c.cards)[0]?.review,
    ).toMatchObject({ pullRequest: pull.url, status: "updated" });
    expect(result.displaced.map((d) => d.value.pullRequest)).toEqual([pull.url]);
    // What was read is left as it was: only the shown copy has the new name.
    expect(value.pullRequest).toBe("https://github.com/acme/app/pull/9");
  });

  test("a name whose own run replaced the one that left is compared by that run's start", () => {
    const [left, own, arriving] = [review("left"), review("own"), review("arriving")];
    const parts = [part(APP, "1", 9, left), part(APP, "2", 2, own), part("acme/new#7", "2", 5, arriving)];
    const result = placed([[APP, left]], { [APP]: 9 }, parts);
    expect(result.data.get(APP)?.runId).toBe("arriving");
  });

  test("a name whose shown run did not leave is left as it is", () => {
    const [stays, left] = [review("stays"), review("left")];
    const result = placed([[APP, stays]], { [APP]: 9 }, [part(APP, "1", 2, left)]);
    expect(result.data.get(APP)).toEqual(stays);
  });
});
