import { describe, expect, test } from "bun:test";
import { buildBoard } from "@/core/board.ts";
import { parseTask } from "@/github/parse.ts";
import { sessionUrls } from "@/github/sessions.ts";
import { formatBoard } from "@/output/text.ts";

// Made-up session ids; never put real ones here.
const A = "https://claude.ai/code/session_01TestAaaaaaaaaaaaaaaaaaa";
const B = "https://claude.ai/code/session_01TestBbbbbbbbbbbbbbbbbbb";

const message = (subject: string, session?: string) =>
  [subject, "", "Body text.", "", "Co-Authored-By: Someone <x@example.com>", session && `Claude-Session: ${session}`]
    .filter((line) => line !== undefined)
    .join("\n");

const prNode = (number: number, messages: string[]) => ({
  number,
  url: `https://github.com/acme/app/pull/${number}`,
  state: "OPEN",
  isDraft: false,
  reviewDecision: null,
  commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
  history: { nodes: messages.map((text) => ({ commit: { message: text } })) },
});

const issue = (pulls: unknown[]) => ({
  __typename: "Issue",
  number: 7,
  title: "Issue 7",
  url: "https://github.com/acme/app/issues/7",
  updatedAt: "2026-12-01T00:00:00Z",
  issueState: "OPEN",
  repository: { nameWithOwner: "acme/app" },
  assignees: { nodes: [] },
  labels: { nodes: [] },
  closedByPullRequestsReferences: { nodes: pulls },
});

describe("sessionUrls", () => {
  test("reads trailers, dedupes, and keeps first-seen order", () => {
    expect(sessionUrls([message("one", A), message("two", B), message("three", A), message("four")])).toEqual([A, B]);
  });
  test("ignores lookalikes", () => {
    const text = [
      `Mentions ${A} in prose.`,
      "Claude-Session: https://example.com/code/session_01Fake",
      `claude-session: ${B}x"<`,
    ];
    expect(sessionUrls(text)).toEqual([]);
  });
});

describe("past sessions on a task", () => {
  test("collects sessions from every linked pull request", () => {
    const task = parseTask(issue([prNode(8, [message("a", A)]), prNode(9, [message("b", B), message("c", A)])]));
    expect(task?.sessions).toEqual([A, B]);
  });
  test("reads a pull request's own commits", () => {
    const task = parseTask({ ...issue([]), __typename: "PullRequest", ...prNode(7, [message("a", B)]) });
    expect(task?.sessions).toEqual([B]);
  });
  test("leaves sessions out when no commit has a trailer", () => {
    expect(parseTask(issue([prNode(8, [message("a")])]))?.sessions).toBeUndefined();
  });
  test("ls counts past sessions", () => {
    const task = parseTask(issue([prNode(8, [message("a", A), message("b", B)])]));
    const text = formatBoard(buildBoard(task ? [task] : []));
    expect(text).toContain("(2 past sessions)");
  });
});
