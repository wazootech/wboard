import { describe, expect, test } from "bun:test";
import { saveRun } from "@/worker/run-tables.ts";
import { session } from "./fixtures/run-world.ts";
import { overrideWorld, PULL, said, type Shown, refused } from "./fixtures/override-world.ts";

describe("what cannot be overridden", () => {
  test("a changed head, patch or decision since the preview refuses", async () => {
    const w = await overrideWorld();
    const shown = (await w.send("gate-override")).body;
    const cases: [Partial<Shown>, string][] = [
      [{ headSha: "d".repeat(40) }, "head changed"],
      [{ patchIdentity: "wbdiff-v1:sha256:ff" }, "patch changed"],
      [{ decisionSeq: shown.decisionSeq + 1 }, "decision changed"],
      [{ decisionSeq: undefined }, "decision changed"],
    ];
    for (const [wrong, says] of cases) {
      const got = await w.send("override-gate", { body: said({ ...shown, ...wrong }) });
      expect(got).toMatchObject({ status: 409, body: { error: expect.stringContaining(says) } });
    }
    w.gh.pullState = "closed";
    expect((await w.send("override-gate", { body: said(shown) })).status).toBe(422);
    expect(w.events()).toEqual([]);
  });

  test("a newer review that is running or gave a verdict replaces the decision", async () => {
    const review = { pullRequest: PULL, round: 2, writer: "ws_0" };
    for (const newer of [
      { review },
      { state: "completed" as const, review: { ...review, verdict: "merge" as const } },
    ]) {
      const w = await overrideWorld();
      saveRun(w.sql, session({ id: "ws_2", intentKey: "r2", startedAt: w.record.startedAt + 1, ...newer }), true);
      await refused(w, 409, "newer review");
    }
  });

  test("an older review of the pull request replaces nothing", async () => {
    const w = await overrideWorld();
    const review = { pullRequest: PULL, round: 0, writer: "ws_0", verdict: "merge" as const };
    const older = { id: "ws_2", intentKey: "r0", startedAt: w.record.startedAt - 1, state: "completed" as const };
    saveRun(w.sql, session({ ...older, review }), true);
    expect((await w.send("override-gate")).status).toBe(200);
  });

  test("a newer review that ended without a verdict, or of another pull request, replaces nothing", async () => {
    const review = { pullRequest: PULL, round: 2, writer: "ws_0" };
    const other = { ...review, pullRequest: "https://github.com/acme/app/pull/6" };
    for (const newer of [{ state: "failed" as const, review }, { review: other }]) {
      const w = await overrideWorld();
      saveRun(w.sql, session({ id: "ws_2", intentKey: "r2", startedAt: w.record.startedAt + 1, ...newer }), true);
      expect((await w.send("override-gate")).status).toBe(200);
    }
  });

  test("a merge, an undecided review, and a run that reviewed nothing", async () => {
    await refused(await overrideWorld("merge"), 409, "allowed the merge");
    await refused(await overrideWorld("undecided"), 409, "has not decided");
    const w = await overrideWorld("human");
    await refused(w, 409, "no such review", "ws_404");
    saveRun(w.sql, session({ id: "ws_0", intentKey: "writer" }), true);
    await refused(w, 409, "no such review", "ws_0");
  });

  test("an iterate decision can be overridden", async () => {
    const w = await overrideWorld("iterate");
    expect((await w.send("override-gate")).status).toBe(200);
  });

  test("a reason is a listed category and 1 to 200 characters", async () => {
    const w = await overrideWorld();
    const shown = (await w.send("gate-override")).body;
    for (const wrong of [{ reasonCategory: "because" }, { why: " " }, { why: "x".repeat(201) }, { why: 7 }])
      expect((await w.send("override-gate", { body: said(shown, wrong) })).status).toBe(400);
    expect(w.events()).toEqual([]);
  });
});
