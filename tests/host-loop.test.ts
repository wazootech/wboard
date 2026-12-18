import { describe, expect, test } from "bun:test";
import { hostPlace } from "@/backend/host-adapter.ts";
import { hostStart } from "@/hosted/host-start.ts";
import type { RunMessage } from "@/presence/run-wire.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { HEAD_SHA } from "./fixtures/fake-github.ts";
import { HOST_FINDINGS, hostWorld, isHost, PR, TASK } from "./fixtures/host-world.ts";

const PLACE = { login: "ada", machine: "box", harness: "claude-code" };

/** loop answers each role the way a run of the whole loop goes: done, ITERATE, fixed, then MERGE in round 2. */
const loop = (run: RunMessage): string => {
  if (run.role.kind === "writer" || run.role.kind === "fixer") return `Opened it.\nWBOARD: DONE ${PR}`;
  if (run.role.round === 1) return `${HOST_FINDINGS}\nBLOCKERS: 1\nWBOARD: REVIEW ITERATE x must be 2`;
  return "nit: fine\nBLOCKERS: 0\nWBOARD: REVIEW MERGE";
};

describe("the review loop on a person's host (#256)", () => {
  test("writer done, reviewer on that host, ITERATE, fixer there with local findings, then round 2", async () => {
    const w = hostWorld(loop);
    await hostStart(w.starts, PLACE, TASK);
    await w.settle();
    expect(w.leases).toMatchObject([{ task: TASK, machine: "box", harness: "claude-code" }]);

    const sync = () => ((w.now.at += 1_000), syncOrg(w.deps));
    await sync(); // the writer's done report starts the round-1 reviewer on box
    await w.settle();
    await sync(); // ITERATE starts the fixer on box
    await w.settle();
    await sync(); // the fixer's done report starts the round-2 reviewer on box
    await w.settle();
    await sync(); // round 2 is recorded

    const roles = w.launched.map(({ run }) => `${run.role.kind}${"round" in run.role ? run.role.round : ""}`);
    expect(roles).toEqual(["writer", "reviewer1", "fixer1", "reviewer2"]);
    const records = w.records();
    expect(records.every(isHost)).toBe(true);
    expect(records.every((record) => record.payer === "personal")).toBe(true);
    expect(records.every((record) => hostPlace(record.meta)?.machine === "box")).toBe(true);
    const reviews = records.filter((record) => record.review).map((record) => record.review);
    expect(reviews).toMatchObject([
      { round: 1, verdict: "iterate", head: HEAD_SHA, action: { outcome: "iterate" } },
      { round: 2, verdict: "merge" },
    ]);
    expect(records.find((record) => record.fixes)).toMatchObject({ state: "completed", done: PR });
    // No API money is spent: every spend line is zero cents, with the run's token counts.
    expect(w.spend.every((line) => line.cents === 0)).toBe(true);
    expect(w.spend.some((line) => line.inputTokens === 100)).toBe(true);
  });

  test("the host builds each prompt; the fixer's holds the findings, which never reach the server", async () => {
    const w = hostWorld(loop);
    await hostStart(w.starts, PLACE, TASK);
    for (let i = 0; i < 3; i++) {
      await w.settle();
      w.now.at += 1_000;
      await syncOrg(w.deps);
    }
    await w.settle();
    const [writer, reviewer, fixer] = w.launched;
    expect(writer?.argv.slice(0, 6)).toEqual([
      "claude",
      "-p",
      "--output-format",
      "json",
      "--model",
      "claude-sonnet-5-5",
    ]);
    const slash = (text = "") => text.replaceAll("\\", "/");
    expect(slash(writer?.argv.at(-1))).toContain("/w/worktrees/app/wboard-7");
    expect(writer?.argv.at(-1)).not.toContain("/workspace/repo");
    expect(writer?.env).toEqual({ WBOARD_RUN: writer?.run.id ?? "", WBOARD_ROLE: "writer" });
    expect(slash(reviewer?.cwd)).toBe("/w/worktrees/app/wboard-7-review");
    expect(reviewer?.argv.at(-1)).toContain("Review pull request");
    expect(reviewer?.env.GH_TOKEN).toBe("");
    expect(fixer?.argv.at(-1)).toContain(HOST_FINDINGS);
    // The server sent structured fields only, and the host sent back no findings and no transcript.
    expect(w.toHost.join("\n")).not.toContain("Review pull request");
    expect(w.toHost.join("\n")).not.toContain("local-only-finding");
    expect(w.toServer.join("\n")).not.toContain("local-only-finding");
    expect(JSON.stringify(w.records())).not.toContain("local-only-finding");
    const sent = w.toHost.map((text) => JSON.parse(text) as { type: string; role?: { kind: string } });
    expect(sent.find((message) => message.role?.kind === "fixer")).toMatchObject({
      type: "run",
      role: { kind: "fixer", round: 1, reviewerRun: reviewer?.run.id, summary: "x must be 2" },
    });
  });

  test("a reviewer whose host is gone fails to a person with the reason", async () => {
    const w = hostWorld(loop);
    await hostStart(w.starts, PLACE, TASK);
    await w.settle();
    w.sockets.length = 0;
    await syncOrg(w.deps);
    const reviewer = w.records().find((record) => record.review);
    expect(reviewer).toMatchObject({ state: "failed", reason: expect.stringContaining("box is not connected") });
  });

  test("a Start to a host that is not connected fails the record and frees the task", async () => {
    const w = hostWorld(loop);
    w.sockets.length = 0;
    await expect(hostStart(w.starts, PLACE, TASK)).rejects.toThrow("box is not connected");
    expect(w.records()).toMatchObject([{ state: "failed", adapter: "host" }]);
  });
});
