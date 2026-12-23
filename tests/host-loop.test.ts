import { describe, expect, test } from "bun:test";
import { hostPlace } from "@/backend/host-adapter.ts";
import { hostStart } from "@/hosted/host-start.ts";
import type { RunMessage } from "@/presence/run-wire.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { hostReview } from "@/worker/host-sync.ts";
import { HEAD_SHA } from "./fixtures/fake-github.ts";
import { CREDENTIALS, MERGING } from "./fixtures/review-acting.ts";
import { testSettings, watchTokens } from "./fixtures/review-settings.ts";
import { HOST_FINDINGS, hostWorld, isHost, PR, RUNS, TASK } from "./fixtures/host-world.ts";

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
    expect(w.spend.find((line) => line.session === records[0]?.nativeId)?.harness).toBe("claude-code");
  });

  test("each host run's attempt names the run's harness and its host place (#294)", async () => {
    const w = hostWorld(loop);
    await hostStart(w.starts, PLACE, TASK);
    await w.settle();
    const [run] = w.records();
    expect(run?.attempts).toHaveLength(1);
    expect(run?.attempts[0]?.started.harness).toBe(run?.harness);
    expect(run?.harness).toBe("claude-code");
    expect(run?.attempts[0]?.native.instance).toBe("ada/box");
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
    expect(slash(writer?.input)).toContain("/w/worktrees/app/wboard-7");
    expect(writer?.input).not.toContain("/workspace/repo");
    expect(writer?.env).toEqual({ WBOARD_RUN: writer?.run.id ?? "", WBOARD_ROLE: "writer" });
    expect(slash(reviewer?.cwd)).toBe(`/w/worktrees/app/wboard-7-review-${reviewer?.run.id}`);
    expect(reviewer?.input).toContain("Review pull request");
    expect(reviewer?.env.GH_TOKEN).toBe("");
    expect(fixer?.input).toContain(HOST_FINDINGS);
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

/** runLoop runs a host world from Start through four syncs, settling the host between them. */
async function runLoop(w: ReturnType<typeof hostWorld>) {
  await hostStart(w.starts, PLACE, TASK);
  for (let i = 0; i < 4; i++) {
    await w.settle();
    w.now.at += 1_000;
    await syncOrg(w.deps);
  }
}

describe("a host verdict is advisory (#256)", () => {
  test("a host review never merges with the org's credential, even with auto-merge on", async () => {
    const w = hostWorld(loop, { policy: MERGING, ...CREDENTIALS });
    await runLoop(w);
    const last = w.records().find((record) => record.review?.round === 2);
    expect(last?.review).toMatchObject({ verdict: "merge", action: { outcome: "human" } });
    expect(w.gh.calls.filter((call) => call.method === "PUT")).toEqual([]);
  });

  test("hostReview drops the merge credential and turns auto-merge off", async () => {
    const settings = hostReview(testSettings(fetch, { policy: MERGING, ...CREDENTIALS }), "acme");
    const repo = (await settings?.directory.resolve("acme/app"))!;
    const merged = await settings?.provider.write.merge({ change: { repo, id: "9" }, expect: { repo, id: "abc" } });
    expect(merged).toMatchObject({ ok: false, refusal: "not_granted" });
    expect(settings?.policy.autoMerge).toBe(false);
    expect(settings?.payer).toBe("personal");
  });

  test("a host review reads with the read-only token, never the org's merge secret", async () => {
    const watched = watchTokens(async () => new Response("no", { status: 404 }));
    const given = { policy: MERGING, ...CREDENTIALS, token: "read-token" };
    const settings = hostReview(testSettings(watched.fetch, given), "acme")!;
    expect(await watched.tokenOf(await settings.reader("app", "acme"))).toBe("read-token");
  });
});

describe("a long prompt (#256)", () => {
  const long = "+".repeat(50_000);
  test("goes on stdin when the command has no {prompt}", async () => {
    const w = hostWorld(loop);
    w.gh.options.diff = long;
    await runLoop(w);
    const reviewer = w.launched.find(({ run }) => run.role.kind === "reviewer");
    expect(reviewer?.input?.length).toBeGreaterThan(40_000);
    expect(reviewer?.argv.join(" ").length).toBeLessThan(200);
  });

  test("is refused, with the fix named, when {prompt} would put it on the command line", async () => {
    const withPrompt = { "claude-code": [...(RUNS["claude-code"] ?? []), "{prompt}"] };
    const w = hostWorld(loop, {}, withPrompt);
    w.gh.options.diff = long;
    await runLoop(w);
    expect(w.launched.map(({ run }) => run.role.kind)).toEqual(["writer"]);
    const reviewer = w.records().find((record) => record.review);
    expect(reviewer).toMatchObject({ state: "failed", reason: expect.stringContaining("drop {prompt}") });
  });
});

describe("a host reviewer reports finding counts, never text (#318)", () => {
  test("ITERATE and MERGE statuses carry findings and an output hash; a failed run carries none", async () => {
    const replies = [
      [`${HOST_FINDINGS}\nBLOCKERS: 1\nWBOARD: REVIEW ITERATE fix x`, "iterate", 1],
      ["nit: fine\nBLOCKERS: 0\nWBOARD: REVIEW MERGE", "merge", 0],
    ] as const;
    for (const [reply, verdict, blocking] of replies) {
      const w = hostWorld((run) => (run.role.kind === "reviewer" ? reply : `Opened it.\nWBOARD: DONE ${PR}`));
      await hostStart(w.starts, PLACE, TASK);
      await w.settle();
      w.now.at += 1_000;
      await syncOrg(w.deps);
      await w.settle();
      const review = w.toServer.map((text) => JSON.parse(text)).find((status) => status.review)?.review;
      expect(review).toMatchObject({ verdict, findings: { blocking } });
      expect(review.outputHash).toMatch(/^[0-9a-f]{64}$/);
      expect(w.toServer.join("\n")).not.toContain("local-only-finding-7f3a");
    }
    const failing = hostWorld(() => "no verdict here");
    await hostStart(failing.starts, PLACE, TASK);
    await failing.settle();
    expect(failing.toServer.join("\n")).not.toContain('"findings"');
  });
});

test("a host reviewer's refused MERGE reaches the card with its reason, not its text (#170)", async () => {
  const reply = "major: local-only-finding\nBLOCKERS: 0\nWBOARD: REVIEW MERGE";
  const w = hostWorld((run) => (run.role.kind === "reviewer" ? reply : `Opened it.\nWBOARD: DONE ${PR}`));
  await hostStart(w.starts, PLACE, TASK);
  await w.settle();
  w.now.at += 1_000;
  await syncOrg(w.deps);
  await w.settle();
  w.now.at += 1_000;
  await syncOrg(w.deps);
  const reviewer = w.records().find((record) => record.review);
  const reason = "review refused: MERGE with a severity word on line 1";
  expect(reviewer).toMatchObject({ state: "failed", reason });
  expect(w.toServer.join("\n")).not.toContain("local-only-finding");
});
