import { describe, expect, test } from "bun:test";
import { watchChanges } from "@/commands/watch.ts";
import { buildBoard, type Holder } from "@/core/board.ts";
import type { Suggestion } from "@/core/next.ts";
import type { Task } from "@/core/task.ts";
import { changeJson, changeLine } from "@/output/events.ts";
import { boardLines, field, suggestionLines } from "@/output/lines.ts";
import { CLEAR, frame, NO_TASKS, NOTHING_NEXT, renderBoard, renderNext } from "@/output/render.ts";
import { ChangeTracker } from "@/presence/changes.ts";
import type { PresenceClient } from "@/presence/client.ts";
import type { PresenceEvent, PresenceRecord } from "@/presence/types.ts";

const task = (id: string, over: Partial<Task> = {}): Task => ({
  id,
  kind: "issue",
  repo: "acme/app",
  number: 1,
  title: id,
  url: `https://github.com/${id}`,
  state: "open",
  assignees: [],
  labels: [],
  updatedAt: "2026-12-01",
  ...over,
});

const holder: Holder = { login: "ada", agent: "codex", harness: "codex", activity: "coding", seenAt: 0, stale: false };

const record = (taskId: string, over: Partial<PresenceRecord> = {}): PresenceRecord => ({
  task: taskId,
  session: "s",
  harness: "codex",
  agent: "codex",
  activity: "coding",
  note: "bisecting",
  login: "ada",
  claimedAt: 0,
  seenAt: 0,
  expiresAt: Number.MAX_SAFE_INTEGER,
  ...over,
});

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);
const TIME = "2026-12-10T12:00:00.000Z";

describe("ls piped (#20)", () => {
  test("prints one tab-separated card per line, with no header", () => {
    const columns = buildBoard(
      [task("acme/app#1", { priority: "P1", title: "fix\tthe\nbug" }), task("acme/app#2")],
      new Map([["acme/app#1", holder]]),
    );
    expect(boardLines(columns)).toBe(
      "todo\t-\tacme/app#2\t\tacme/app#2\t\ncoding\tP1\tacme/app#1\tcodex via ada\tfix the bug\t\n",
    );
  });
  test("adds the machine as the last column, and keeps it out of the holder column", () => {
    const columns = buildBoard([task("acme/app#1")], new Map([["acme/app#1", { ...holder, machine: "box" }]]));
    expect(boardLines(columns)).toBe("coding\t-\tacme/app#1\tcodex via ada\tacme/app#1\tbox\n");
  });
  test("leaves done out unless asked for", () => {
    const columns = buildBoard([task("acme/app#3", { state: "closed" })]);
    expect(boardLines(columns)).toBe("");
    expect(boardLines(columns, true)).toBe("done\t-\tacme/app#3\t\tacme/app#3\t\n");
  });
  test("field turns tabs and line breaks into spaces", () => {
    expect(field("a\t\tb\r\nc")).toBe("a b c");
    expect(field(undefined)).toBe("");
  });
  test("a terminal keeps the grouped view", () => {
    const out = renderBoard(buildBoard([task("acme/app#1")]), { json: false, tty: true, done: false });
    expect(out.stdout).toContain("todo (1)");
    expect(out.code).toBe(0);
  });
  test("json is unchanged", () => {
    const columns = buildBoard([task("acme/app#1")]);
    const out = renderBoard(columns, { json: true, tty: false, done: false });
    expect(JSON.parse(out.stdout)).toEqual(JSON.parse(JSON.stringify(columns)));
  });
});

describe("next piped (#21)", () => {
  const suggestions: Suggestion[] = [{ task: task("acme/app#4", { title: "a\ttitle" }), reason: "unassigned, P2" }];
  test("prints one line per suggestion, id first", () => {
    expect(suggestionLines(suggestions)).toBe("acme/app#4\ta title\tunassigned, P2\thttps://github.com/acme/app#4\n");
    expect(renderNext(suggestions, { json: false, tty: false }).stdout).toBe(suggestionLines(suggestions));
  });
  test("a terminal gets the URL on its own line", () => {
    expect(renderNext(suggestions, { json: false, tty: true }).stdout).toContain("\n  https://github.com/acme/app#4\n");
  });
});

describe("empty results (#22)", () => {
  test("ls prints nothing on stdout, says so on stderr, and exits 1", () => {
    for (const tty of [true, false]) {
      expect(renderBoard(buildBoard([]), { json: false, tty, done: false })).toEqual({
        stdout: "",
        stderr: NO_TASKS,
        code: 1,
      });
    }
  });
  test("ls counts a board of only done cards as empty unless --done", () => {
    const columns = buildBoard([task("acme/app#3", { state: "closed" })]);
    expect(renderBoard(columns, { json: false, tty: false, done: false }).code).toBe(1);
    expect(renderBoard(columns, { json: false, tty: false, done: true }).code).toBe(0);
  });
  test("ls --json prints [] and exits 1", () => {
    expect(renderBoard(buildBoard([]), { json: true, tty: false, done: false })).toEqual({
      stdout: "[]\n",
      stderr: "",
      code: 1,
    });
  });
  test("next prints nothing on stdout, says so on stderr, and exits 1", () => {
    expect(renderNext([], { json: false, tty: false })).toEqual({ stdout: "", stderr: NOTHING_NEXT, code: 1 });
    expect(renderNext([], { json: true, tty: true })).toEqual({ stdout: "[]\n", stderr: "", code: 1 });
  });
});

describe("watch (#23)", () => {
  test("tells held, claim, renew and release apart", () => {
    const tracker = new ChangeTracker();
    const kinds = (event: PresenceEvent) => tracker.changes(event, NOW).map((c) => `${c.event} ${c.task}`);
    expect(kinds({ type: "snapshot", records: [record("a/b#1")] })).toEqual(["held a/b#1"]);
    expect(kinds({ type: "put", record: record("a/b#2") })).toEqual(["claim a/b#2"]);
    expect(kinds({ type: "put", record: record("a/b#2") })).toEqual(["renew a/b#2"]);
    expect(kinds({ type: "release", task: "a/b#1" })).toEqual(["release a/b#1"]);
    // A reconnect's snapshot repeats nothing already seen and reports what went away meanwhile.
    expect(kinds({ type: "snapshot", records: [record("a/b#3")] })).toEqual(["release a/b#2", "held a/b#3"]);
  });
  test("prints a tab-separated line, and keeps the holder on release", () => {
    const tracker = new ChangeTracker();
    const put = record("a/b#1", { note: "two\tparts", machine: "box" });
    const [claim] = tracker.changes({ type: "put", record: put }, NOW);
    const [release] = tracker.changes({ type: "release", task: "a/b#1" }, NOW);
    expect(claim && changeLine(claim)).toBe(`${TIME}\tclaim\ta/b#1\tcodex via ada\tcoding\ttwo parts\tbox\n`);
    expect(release && changeLine(release)).toBe(`${TIME}\trelease\ta/b#1\tcodex via ada\t\t\tbox\n`);
  });
  test("--json prints one JSON object per line", () => {
    const line = changeJson({ time: NOW, event: "claim", task: "a/b#1", record: record("a/b#1") });
    expect(line.endsWith("\n") && !line.slice(0, -1).includes("\n")).toBe(true);
    expect(JSON.parse(line)).toMatchObject({ time: TIME, event: "claim", task: "a/b#1", record: { login: "ada" } });
  });
  test("watchChanges writes a line per event from the client", () => {
    let send: (event: PresenceEvent) => void = () => {};
    const client: Pick<PresenceClient, "watch"> = { watch: (onEvent) => ((send = onEvent), () => {}) };
    const lines: string[] = [];
    watchChanges(client, true, (line) => lines.push(line));
    send({ type: "snapshot", records: [] });
    send({ type: "put", record: record("a/b#1") });
    expect(lines.map((line) => JSON.parse(line).event)).toEqual(["claim"]);
  });
});

describe("ls --watch (#24)", () => {
  test("a terminal frame clears the screen and draws the grouped view", () => {
    const out = frame(buildBoard([task("acme/app#1")]), { tty: true, done: false });
    expect(out.startsWith(CLEAR)).toBe(true);
    expect(out).toContain("todo (1)");
    expect(frame(buildBoard([]), { tty: true, done: false })).toBe(`${CLEAR}${NO_TASKS}`);
  });
  test("a piped frame is a block of lines, then a blank line", () => {
    expect(frame(buildBoard([task("acme/app#1")]), { tty: false, done: false })).toBe(
      "todo\t-\tacme/app#1\t\tacme/app#1\t\n\n",
    );
  });
});
