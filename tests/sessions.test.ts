import { describe, expect, test } from "bun:test";
import { buildBoard, type Card, type Holder } from "@/core/board.ts";
import { parseTask } from "@/github/parse.ts";
import { hookUrl } from "@/commands/hook.ts";
import { isSessionUrl, sessionUrls } from "@/github/sessions.ts";
import { formatBoard, holderText } from "@/output/text.ts";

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

describe("isSessionUrl", () => {
  test("accepts exactly one claude.ai session link", () => {
    expect(isSessionUrl(A)).toBe(true);
  });
  test.each([
    "http://claude.ai/code/session_01Abc",
    "https://claude.ai.evil.com/code/session_01Abc",
    "https://claudexai/code/session_01Abc",
    "https://claude.ai/code/session_",
    "https://claude.ai/code/session_01Abc/../x",
    "https://claude.ai/code/session_01Abc\n",
    ` ${A}`,
    `${A}#x`,
    "https://claude.ai/code/01Abc",
    "a1b2c3d4-0000-0000-0000-000000000000",
  ])("refuses %p", (value) => {
    expect(isSessionUrl(value)).toBe(false);
  });
  test("refuses non-strings and very long links", () => {
    expect(isSessionUrl(undefined)).toBe(false);
    expect(isSessionUrl(`${A}${"a".repeat(200)}`)).toBe(false);
  });
});

describe("hookUrl", () => {
  test("uses Claude Code's claude.ai session id, and nothing else", () => {
    expect(hookUrl({ CLAUDE_CODE_BRIDGE_SESSION_ID: "session_01TestAaaaaaaaaaaaaaaaaaa" })).toBe(A);
    expect(hookUrl({})).toBeUndefined();
    expect(hookUrl({ CLAUDE_CODE_BRIDGE_SESSION_ID: "a1b2c3d4-0000-0000-0000-000000000000" })).toBeUndefined();
    expect(hookUrl({ CLAUDE_CODE_BRIDGE_SESSION_ID: "session_x/../evil" })).toBeUndefined();
  });
});

describe("holderText", () => {
  const holder = (machine?: string, stale = false): Holder => {
    return { login: "ada", agent: "claude", harness: "claude-code", activity: "coding", machine, seenAt: 0, stale };
  };
  const card = (machine?: string, stale = false): Card => {
    const task = parseTask(issue([]));
    if (!task) throw new Error("fixture did not parse");
    return { task, column: "coding", holder: holder(machine, stale) };
  };
  test("says where the holder runs, unless asked not to", () => {
    expect(holderText(card("box"))).toBe("claude via ada on box");
    expect(holderText(card("box", true))).toBe("claude via ada on box (stale)");
    expect(holderText(card("box"), { machine: false })).toBe("claude via ada");
    expect(holderText(card())).toBe("claude via ada");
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
