import { describe, expect, test } from "bun:test";
import { PAGE as page } from "@/web/assets.ts";
import type { Card } from "@/core/board.ts";
import { parseTask } from "@/github/parse.ts";

// The page's script is plain browser code, so the count is read out of it between its markers.
const source = /\/\/ needsYouStart\n([\s\S]*?)\/\/ needsYouEnd/.exec(page)?.[1] ?? "";
const needsYou = new Function(`${source}; return needsYou;`)() as (
  columns: { cards: Partial<Card>[] }[],
  login: string,
  teams?: string[],
) => number;

const titleSource = /\/\/ titleStart\n([\s\S]*?)\/\/ titleEnd/.exec(page)?.[1] ?? "";
interface Doc {
  title: string;
  hidden: boolean;
}
const makeTitle = new Function(`${titleSource}; return makeTitle;`)() as (
  doc: Doc,
  base: string,
) => { set(count: number): void; reset(): void; seen(): void };

const pull = (over = {}) => ({ number: 2, url: "https://x/pull/2", state: "open", draft: false, ...over });
const card = (over: Record<string, unknown> = {}) => ({
  task: { id: "a/b#1", pull: pull() },
  column: "review",
  ...over,
});
const count = (cards: unknown[], login = "Ada", teams: string[] = []) =>
  needsYou([{ cards: cards as Partial<Card>[] }], login, teams);
const holder = (over = {}) => ({ login: "ada", stale: false, ...over });

describe("needsYou", () => {
  test("counts a review wboard handed to you, and only to its pilot (#158)", () => {
    const handed = { status: "needs-you", pilot: "ada", round: 2, reason: "the reviewer asked for a person" };
    expect(count([card({ review: handed })])).toBe(1);
    expect(count([card({ review: handed })], "bob")).toBe(0);
    expect(count([card({ review: { ...handed, status: "fixing" } })])).toBe(0);
    expect(count([card({ review: handed, holder: holder({ stale: true }) })])).toBe(1);
    expect(count([card({ review: handed, column: "done" })])).toBe(0);
  });

  test("counts nothing when nothing needs you", () => {
    expect(count([card(), card({ holder: holder() }), card({ holder: holder({ login: "bob", stale: true }) })])).toBe(
      0,
    );
  });
  test("counts a held task whose CI failed or got changes requested", () => {
    expect(count([card({ column: "ci-failed", holder: holder() })])).toBe(1);
    expect(
      count([card({ column: "pr", task: { id: "a/b#1", pull: pull({ review: "changes" }) }, holder: holder() })]),
    ).toBe(1);
    expect(count([card({ column: "ci-failed", holder: holder({ login: "bob" }) })])).toBe(0);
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

test("counts a pull request waiting on a team you belong to, once", () => {
  const asked = { id: "a/b#1", pull: pull({ reviewers: ["acme/core", "bob"] }) };
  expect(count([card({ task: asked })], "Ada", ["Acme/Core"])).toBe(1);
  expect(count([card({ task: asked })], "Ada", ["acme/other"])).toBe(0);
  expect(count([card({ task: asked })])).toBe(0);
  const both = { id: "a/b#1", pull: pull({ reviewers: ["ada", "acme/core"] }) };
  expect(count([card({ task: both })], "Ada", ["acme/core"])).toBe(1);
});

test("a done task is not counted, and a pull request is counted once", () => {
  expect(count([card({ column: "done", holder: holder({ stale: true }) })])).toBe(0);
  expect(count([card({ column: "done", task: { id: "a/b#1", pull: pull({ reviewers: ["ada"] }) } })])).toBe(0);
  // Held and stale, failing, and asked for review: the same pull request, so one.
  const same = { id: "a/b#1", pull: pull({ checks: "failure", reviewers: ["ada"] }) };
  expect(count([card({ column: "ci-failed", task: same, holder: holder({ stale: true }) })])).toBe(1);
  expect(count([card({ task: same }), card({ column: "ci-failed", task: same, holder: holder() })])).toBe(1);
});

test("a closed pull request is not counted", () => {
  const closed = { id: "a/b#1", pull: pull({ state: "closed", checks: "failure", reviewers: ["ada"] }) };
  expect(count([card({ column: "pr", task: closed, holder: holder() })])).toBe(0);
  expect(count([card({ task: closed })])).toBe(0);
});

test("counts a held draft whose checks failed, whatever its column", () => {
  const draft = { id: "a/b#1", pull: pull({ draft: true, checks: "failure" }) };
  expect(count([card({ column: "pr", task: draft, holder: holder() })])).toBe(1);
  expect(count([card({ column: "pr", task: draft, holder: holder({ login: "bob" }) })])).toBe(0);
});

describe("the tab title", () => {
  const start = (hidden = false) => {
    const doc = { title: "wboard", hidden };
    return { doc, title: makeTitle(doc, "wboard · acme") };
  };
  test("leads with the count", () => {
    const { doc, title } = start();
    title.set(2);
    expect(doc.title).toBe("(2) wboard · acme");
    title.set(0);
    expect(doc.title).toBe("wboard · acme");
  });
  test("marks a rise while the tab is hidden, and looking clears it", () => {
    const { doc, title } = start(true);
    title.set(1);
    expect(doc.title).toBe("• (1) wboard · acme");
    title.set(1);
    expect(doc.title).toBe("• (1) wboard · acme");
    doc.hidden = false;
    title.seen();
    expect(doc.title).toBe("(1) wboard · acme");
  });
  test("sets no dot for a visible tab or a count that fell", () => {
    const visible = start();
    visible.title.set(3);
    expect(visible.doc.title).toBe("(3) wboard · acme");
    const hidden = start(true);
    hidden.doc.hidden = false;
    hidden.title.set(3);
    hidden.doc.hidden = true;
    hidden.title.set(2);
    expect(hidden.doc.title).toBe("(2) wboard · acme");
  });
  test("a failed load resets to the plain name", () => {
    const { doc, title } = start(true);
    title.set(2);
    title.reset();
    expect(doc.title).toBe("wboard · acme");
  });
  test("a failed load keeps the last count, so an unchanged count after it sets no dot", () => {
    const { doc, title } = start(true);
    title.set(1);
    doc.hidden = false;
    title.seen();
    doc.hidden = true;
    title.reset();
    title.set(1);
    expect(doc.title).toBe("(1) wboard · acme");
    title.reset();
    title.set(2);
    expect(doc.title).toBe("• (2) wboard · acme");
  });
  test("a failed load hides a real dot, and the dot returns when the next load has the same count", () => {
    const { doc, title } = start(true);
    title.set(1);
    title.set(2);
    expect(doc.title).toBe("• (2) wboard · acme");
    title.reset();
    expect(doc.title).toBe("wboard · acme");
    title.set(2);
    expect(doc.title).toBe("• (2) wboard · acme");
  });
  test("the page starts from the bare name, and updates the title only when a load is done", () => {
    expect(page).toContain("<title>wboard</title>");
    expect(page).toContain("if (view.done) title.set(");
    expect(page).toContain("title.reset();");
  });
});

test("parses who was asked to review a pull request", () => {
  const task = parseTask({
    __typename: "PullRequest",
    number: 2,
    title: "t",
    url: "u",
    updatedAt: "2026-12-01T00:00:00Z",
    repository: { nameWithOwner: "acme/app" },
    state: "OPEN",
    isDraft: false,
    reviewRequests: {
      nodes: [
        { requestedReviewer: { login: "Ada" } },
        { requestedReviewer: { combinedSlug: "Acme/Core" } },
        { requestedReviewer: {} },
      ],
    },
  });
  expect(task?.pull?.reviewers).toEqual(["ada", "acme/core"]);
});
