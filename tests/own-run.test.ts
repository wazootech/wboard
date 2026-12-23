import { describe, expect, test } from "bun:test";
import { overrideWorld } from "./fixtures/override-world.ts";
import { waiverWorld } from "./fixtures/waiver-world.ts";

// The signer's account number, held by an account of another provider: comparing `userId` alone would call it theirs.
const identity = {
  profile: "prof_00000000-0000-4000-8000-000000000042" as const,
  provider: { kind: "gitlab", instance: "gitlab.com" },
  account: "42",
};

describe("a run another provider's account started is nobody's own run here (#250)", () => {
  test("a waiver's preview", async () => {
    const w = await waiverWorld({ run: { identity } });
    expect(await w.send("settlement-waiver")).toMatchObject({ status: 200, body: { ownRun: false } });
  });

  test("a waiver's log mark", async () => {
    const w = await waiverWorld({ run: { identity } });
    expect((await w.send("waive-settlement")).status).toBe(200);
    expect(w.events()).toHaveLength(1);
    expect(JSON.stringify(w.events())).not.toContain("own_run");
  });

  test("an override's preview", async () => {
    const w = await overrideWorld("human", { run: { identity } });
    expect(await w.send("gate-override")).toMatchObject({ status: 200, body: { ownRun: false } });
  });

  test("an override's record", async () => {
    const w = await overrideWorld("human", { run: { identity } });
    expect((await w.send("override-gate")).status).toBe(200);
    expect(w.events()[0]!.detail.own_run).toBeUndefined();
  });
});
