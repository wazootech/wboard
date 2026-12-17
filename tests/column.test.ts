import { describe, expect, test } from "bun:test";
import { buildBoard } from "@/core/board.ts";
import { boardColumn, githubColumn } from "@/core/column.ts";
import { parseTaskId, type Pull, type Task } from "@/core/task.ts";

const task = (over: Partial<Task> = {}): Task => ({
  id: "acme/app#1",
  kind: "issue",
  repo: "acme/app",
  number: 1,
  title: "Fix it",
  url: "https://github.com/acme/app/issues/1",
  state: "open",
  assignees: [],
  labels: [],
  updatedAt: "2026-12-01T00:00:00Z",
  ...over,
});

const pull = (over: Partial<Pull> = {}): Pull => ({ number: 2, url: "u", state: "open", draft: false, ...over });

describe("githubColumn", () => {
  test("a closed issue is done", () => expect(githubColumn(task({ state: "closed" }))).toBe("done"));
  test("an issue with no pull request is todo", () => expect(githubColumn(task())).toBe("todo"));
  test("a closed pull request leaves the issue todo", () =>
    expect(githubColumn(task({ pull: pull({ state: "closed" }) }))).toBe("todo"));
  test("a draft is pr", () => expect(githubColumn(task({ pull: pull({ draft: true }) }))).toBe("pr"));
  test("changes requested is pr", () => expect(githubColumn(task({ pull: pull({ review: "changes" }) }))).toBe("pr"));
  test("failing checks", () => expect(githubColumn(task({ pull: pull({ checks: "failure" }) }))).toBe("ci-failed"));
  test("pending checks", () => expect(githubColumn(task({ pull: pull({ checks: "pending" }) }))).toBe("ci"));
  test("green and waiting on review", () =>
    expect(githubColumn(task({ pull: pull({ checks: "success" }) }))).toBe("review"));
});

describe("boardColumn", () => {
  test("presence shows on a todo task", () => expect(boardColumn(task(), "coding")).toBe("coding"));
  test("GitHub wins once a pull request is open", () =>
    expect(boardColumn(task({ pull: pull({ draft: true }) }), "coding")).toBe("pr"));
});

describe("buildBoard", () => {
  test("sorts by priority, then most recent", () => {
    const columns = buildBoard([
      task({ id: "a#1", priority: "P2" }),
      task({ id: "a#2", priority: "P0" }),
      task({ id: "a#3" }),
      task({ id: "a#4", priority: "P2", updatedAt: "2026-12-05T00:00:00Z" }),
    ]);
    const todo = columns.find((column) => column.name === "todo");
    expect(todo?.cards.map((card) => card.task.id)).toEqual(["a#2", "a#4", "a#1", "a#3"]);
  });
});

describe("parseTaskId", () => {
  test("normalizes case and space", () => expect(parseTaskId(" Acme/App#12 ")?.id).toBe("acme/app#12"));
  test("rejects shell-shaped text", () => {
    expect(parseTaskId("acme/app#1; rm -rf /")).toBeUndefined();
    expect(parseTaskId("../app#1")).toBeUndefined();
    expect(parseTaskId("acme/app#0")).toBeUndefined();
  });
});
