import { describe, expect, test } from "bun:test";
import { PAGE as page } from "@/web/assets.ts";
import type { Card } from "@/core/board.ts";
import { parseTask } from "@/github/parse.ts";

// The page's script is plain browser code, so the count is read out of it between its markers.
const source = /\/\/ needsYouStart\n([\s\S]*?)\/\/ needsYouEnd/.exec(page)?.[1] ?? "";
const needsYou = new Function(`${source}; return needsYou;`)() as (
  columns: { cards: Partial<Card>[] }[],
  login: string,
) => number;

const pull = (over = {}) => ({ number: 2, url: "https://x/pull/2", state: "open", draft: false, ...over });
const card = (over: Record<string, unknown> = {}) => ({
  task: { id: "a/b#1", pull: pull() },
  stage: "review",
  ...over,
});
const count = (cards: unknown[], login = "Ada") => needsYou([{ cards: cards as Partial<Card>[] }], login);
const holder = (over = {}) => ({ login: "ada", stale: false, ...over });

describe("needsYou", () => {
  test("counts nothing when nothing needs you", () => {
    expect(count([card(), card({ holder: holder() }), card({ holder: holder({ login: "bob", stale: true }) })])).toBe(
      0,
    );
  });
  test("counts a held task whose CI failed or got changes requested", () => {
    expect(count([card({ stage: "ci-failed", holder: holder() })])).toBe(1);
    expect(
      count([card({ stage: "pr", task: { id: "a/b#1", pull: pull({ review: "changes" }) }, holder: holder() })]),
    ).toBe(1);
    expect(count([card({ stage: "ci-failed", holder: holder({ login: "bob" }) })])).toBe(0);
  });
  test("counts a stale hold, but not an active one", () => {
    expect(count([card({ holder: holder({ stale: true }) })])).toBe(1);
    expect(count([card({ holder: holder() })])).toBe(0);
  });
  test("counts a pull request waiting on your review, once, and not a draft", () => {
    const waiting = { id: "a/b#1", pull: pull({ reviewers: ["ada"] }) };
    expect(count([card({ task: waiting }), card({ task: { ...waiting, id: "a/b#2" } })])).toBe(1);
    expect(count([card({ task: { id: "a/b#1", pull: pull({ reviewers: ["ada"], draft: true }) } })])).toBe(0);
    expect(count([card({ task: { id: "a/b#1", pull: pull({ reviewers: ["bob"] }) } })])).toBe(0);
  });
});

test("the title leads with the count, and the page starts from the bare name", () => {
  expect(page).toContain("<title>wboard</title>");
  expect(page).toContain("document.title");
});

test("parses who was asked to review a pull request", () => {
  const task = parseTask({
    __typename: "PullRequest",
    number: 2,
    title: "t",
    url: "u",
    updatedAt: "2026-12-01T00:00:00Z",
    repository: { nameWithOwner: "acme/app" },
    number_: 0,
    state: "OPEN",
    isDraft: false,
    reviewRequests: { nodes: [{ requestedReviewer: { login: "Ada" } }, { requestedReviewer: {} }] },
  });
  expect(task?.pull?.reviewers).toEqual(["ada"]);
});
