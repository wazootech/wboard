import { expect, test } from "bun:test";
import { hostAdapter } from "@/backend/host-adapter.ts";
import { newRecord } from "@/backend/records.ts";
import type { RunRecord } from "@/core/run.ts";
import { liveSessions, type Registry } from "@/worker/mailbox.ts";
import { NOW } from "./fixtures/event-draft.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { SEEDED } from "./fixtures/memory-sql.ts";
import { session, world } from "./fixtures/run-world.ts";

const PR = "https://github.com/acme/app/pull/1";
const review = { pullRequest: PR, round: 1, writer: "ws_w" };

/** linked is a writer with a reviewer and a fixer under its delegation, stored as separate runs. */
function linked() {
  const { sessions } = world();
  sessions.add(session({ id: "ws_w", intentKey: "w", done: PR }));
  sessions.add(session({ id: "ws_r", intentKey: "r", review }));
  sessions.add(session({ id: "ws_f", intentKey: "f", fixes: { ...review, reviewer: "ws_r" } }));
  return sessions;
}

test("a reviewer and a fixer are separate runs under the writer's delegation", () => {
  const live = linked().live();
  expect(new Set(live.map((run) => run.id)).size).toBe(3);
  expect(live.map((run) => run.delegation)).toEqual([SEEDED, SEEDED, SEEDED]);
});

test("the review and fix records link back to the writer, the reviewer, and the pull request", () => {
  const sessions = linked();
  expect(sessions.get("ws_r")?.review).toMatchObject({ writer: "ws_w", pullRequest: PR });
  expect(sessions.get("ws_f")?.fixes).toMatchObject({ reviewer: "ws_r", writer: "ws_w", pullRequest: PR });
  expect(sessions.get("ws_w")?.done).toBe(PR);
});

test("ending a task's lease, by release or lapse, ends only the writer", () => {
  for (const endedBy of ["release", "lease-expiry"] as const) {
    const sessions = linked();
    expect(sessions.endForTask("acme/app#7", endedBy).map((run) => run.id)).toEqual(["ws_w"]);
    expect(
      sessions
        .live()
        .map((run) => run.id)
        .sort(),
    ).toEqual(["ws_f", "ws_r"]);
  }
});

test("newRecord gives a host run local and a managed-agents run cloud", () => {
  const intent = { pilot: { userId: 42, login: "ada" }, task: "acme/app#7", model: "m", payer: "org" as const };
  const host = hostAdapter({
    send: () => Promise.resolve(),
    read: () => Promise.reject(new Error("unused")),
    stop: () => Promise.resolve(),
  });
  const cloud = Object.assign(new FakeAdapter(), { id: "managed-agents" });
  expect(newRecord(intent, host, NOW).kind).toBe("local");
  expect(newRecord(intent, cloud, NOW).kind).toBe("cloud");
});

test("the run listing shows each registry run's kind, and a lease holder has none", () => {
  const live: RunRecord[] = [session({ id: "ws_c", kind: "cloud" }), session({ id: "ws_l", kind: "local" })];
  const held = [{ session: "s1", login: "ada", harness: "codex", task: "acme/app#9" }] as unknown as Registry["held"];
  const listed = liveSessions({ held, live });
  expect(listed.map((run) => [run.id, run.kind])).toEqual([
    ["ws_c", "cloud"],
    ["ws_l", "local"],
    ["s1", undefined],
  ]);
});
