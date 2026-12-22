import { describe, expect, test } from "bun:test";
import { verifyRange } from "@/core/log/verify.ts";
import { genesisHash } from "@/core/log/hash.ts";
import { overrideApplies } from "@/core/log/override.ts";
import { serveSessionApi } from "@/hosted/session-api.ts";
import { redact } from "@/worker/redact.ts";
import { saveRun } from "@/worker/run-tables.ts";
import { issueSessionToken, sessionTokenKey } from "@/worker/session-token.ts";
import { BOARD, waiverWorld } from "./fixtures/waiver-world.ts";
import { session } from "./fixtures/run-world.ts";
import { overrideWorld, PULL, said, type Shown } from "./fixtures/override-world.ts";

type World = Awaited<ReturnType<typeof overrideWorld>>;

/** refused checks that both routes answer `status` and that nothing was recorded. */
async function refused(w: World, status: number, says: string, run?: string) {
  for (const verb of ["gate-override", "override-gate"] as const) {
    const got = await w.send(verb, { run, body: verb === "override-gate" ? said({}) : undefined });
    expect(got.status).toBe(status);
    expect(got.body.error).toContain(says);
  }
  expect(w.events()).toEqual([]);
}

describe("recording an override", () => {
  test("appends one event that supersedes the decision and names the person, head and patch", async () => {
    const w = await overrideWorld();
    const [decided] = w.events("gate_decided");
    const before = JSON.stringify(w.sql.exec("SELECT * FROM sessions").toArray());
    const count = w.log.tail();
    const shown = await w.send("gate-override");
    expect(shown).toMatchObject({ status: 200, body: { decisionSeq: decided!.seq, outcome: "human", ownRun: true } });
    expect(shown.body.patchIdentity).toBe(await (await waiverWorld()).gateIdentity());
    expect((await w.send("override-gate")).status).toBe(200);
    const [event] = w.events();
    const profile = w.kv.get("github-profile:42") as string;
    expect(event!.actor).toEqual({ kind: "human", profile_id: profile, agent_profile_id: null });
    expect(event!.subject).toMatchObject({ run_id: w.record.id, supersedes_seq: decided!.seq });
    expect(event!.detail).toEqual({
      reason_category: "risk_accepted",
      head_sha: w.gh.head,
      patch_identity: shown.body.patchIdentity,
      own_run: true,
      unreviewed_head: false,
    });
    expect(event!.sensitive).toEqual({ why: "the finding is about dead code" });
    // A record only: the run, its action and the decision are as they were, and no waiver or other event appears.
    expect(JSON.stringify(w.sql.exec("SELECT * FROM sessions").toArray())).toBe(before);
    expect(w.events("gate_decided")).toEqual([decided!]);
    expect(w.log.range(count, 10).map((e) => e.kind)).toEqual(["gate_overridden"]);
    expect(w.rows()).toEqual([]);
    expect(verifyRange(w.log.range(0, 1000), genesisHash("acme")).ok).toBe(true);
  });

  test("a tombstone redacts the reason and the chain still verifies", async () => {
    const w = await overrideWorld();
    const shown = (await w.send("gate-override")).body;
    await w.send("override-gate");
    redact(w.log, w.events()[0]!.seq, w.events()[0]!.actor.profile_id!, "privacy", Date.now());
    expect(w.events()[0]!.sensitive).toEqual({ why: "[redacted]" });
    expect(JSON.stringify(w.sql.exec("SELECT * FROM events").toArray())).not.toContain("dead code");
    expect(w.sql.exec("SELECT * FROM event_sensitive WHERE fields LIKE '%dead code%'").toArray()).toEqual([]);
    expect(verifyRange(w.log.range(0, 1000), genesisHash("acme")).ok).toBe(true);
    expect(JSON.stringify((await w.send("gate-override")).body)).not.toContain("dead code");
    expect((await w.send("override-gate", { body: said(shown) })).status).toBe(409);
    expect(w.events()).toHaveLength(1);
  });

  test("a new push ends an override, and a new one can be recorded for the new head", async () => {
    const w = await overrideWorld();
    await w.send("override-gate");
    expect((await w.send("gate-override")).body.overrides).toMatchObject([{ applies: true }]);
    w.gh.head = "d".repeat(40);
    expect((await w.send("gate-override")).body.overrides).toMatchObject([{ applies: false }]);
    w.gh.line = "two";
    expect((await w.send("gate-override")).body.overrides).toMatchObject([{ applies: false }]);
    expect((await w.send("override-gate")).status).toBe(200);
    expect((await w.send("gate-override")).body.overrides).toMatchObject([{ applies: false }, { applies: true }]);
  });

  test("two clicks at once record it once, and the same person saying something else is refused", async () => {
    const w = await overrideWorld();
    const shown = (await w.send("gate-override")).body;
    const both = await Promise.all([1, 2].map(() => w.send("override-gate", { body: said(shown) })));
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(both[0]!.body.seq).toBe(both[1]!.body.seq);
    expect(w.events()).toHaveLength(1);
    const reworded = await w.send("override-gate", { body: said(shown, { why: "something else" }) });
    expect(reworded).toMatchObject({ status: 409, body: { error: expect.stringContaining("already recorded") } });
    expect(w.events()).toHaveLength(1);
  });

  test("every head a verdict of this review was about counts as reviewed, and no other run's", async () => {
    const [read, middle, last, others] = ["a", "b", "d", "e"].map((c) => c.repeat(40)) as [
      string,
      string,
      string,
      string,
    ];
    const records = [{ headSha: middle }, { headSha: last }, { headSha: others, runId: "ws_other" }];
    const w = await overrideWorld("human", {}, records);
    // Back at the head the reviewer read, the middle of two carries, the last one, and another run's.
    for (const [head, unreviewed] of [
      [read, false],
      [middle, false],
      [last, false],
      [others, true],
    ] as const) {
      w.gh.head = head;
      expect((await w.send("gate-override")).body.unreviewedHead).toBe(unreviewed);
      await w.send("override-gate");
      expect(w.events().at(-1)!.detail.unreviewed_head).toBe(unreviewed);
    }
  });

  test("with no reviewed head stored, the preview and the event say unknown", async () => {
    const review = { pullRequest: PULL, round: 1, writer: "ws_0", verdict: "human" as const };
    const w = await overrideWorld("human", { run: { review } });
    expect((await w.send("gate-override")).body.unreviewedHead).toBe("unknown");
    expect((await w.send("override-gate")).body.unreviewedHead).toBe("unknown");
    expect(w.events()[0]!.detail.unreviewed_head).toBe("unknown");
  });

  test("each person holds their own override", async () => {
    const w = await overrideWorld();
    const shown = (await w.send("gate-override")).body;
    await w.send("override-gate", { body: said(shown) });
    const grace = w.person(43);
    w.gh.userId = 43;
    const got = await w.send("override-gate", { body: said(shown), cookie: await w.cookie(43) });
    expect(got).toMatchObject({ status: 200, body: { by: grace } });
    expect(w.events()).toHaveLength(2);
    // Grace did not start the run, so hers is not marked.
    expect(w.events().map((e) => e.detail.own_run)).toEqual<unknown[]>([true, undefined]);
  });

  test("a head or a patch that moved alone is another override", async () => {
    const w = await overrideWorld();
    await w.send("override-gate");
    w.gh.head = "d".repeat(40);
    await w.send("override-gate");
    expect(w.events()).toHaveLength(2);
    w.gh.line = "two";
    await w.send("override-gate");
    expect(w.events()).toHaveLength(3);
  });

  test("a head the gate did not review is marked in the preview and the event", async () => {
    const w = await overrideWorld();
    expect((await w.send("gate-override")).body.unreviewedHead).toBe(false);
    await w.send("override-gate");
    w.gh.head = "d".repeat(40);
    expect((await w.send("gate-override")).body.unreviewedHead).toBe(true);
    await w.send("override-gate");
    expect(w.events().map((e) => e.detail.unreviewed_head)).toEqual<unknown[]>([false, true]);
  });

  test("two different reasons at once record one", async () => {
    const w = await overrideWorld();
    const shown = (await w.send("gate-override")).body;
    const bodies = [said(shown), said(shown, { reasonCategory: "urgent" })];
    const both = await Promise.all(bodies.map((body) => w.send("override-gate", { body })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(w.events()).toHaveLength(1);
  });
});

describe("who may not", () => {
  test("a run's session token, the writer's or a coordinator's, reaches neither route", async () => {
    const w = await overrideWorld();
    const key = (await sessionTokenKey("ef".repeat(32)))!;
    const app = { ...w.deps.app, sessionKey: key };
    const runs = [
      session({ id: "ws_0", intentKey: "writer", state: "running" }),
      session({
        id: "ws_9",
        intentKey: "coordinator",
        state: "running",
        factoryRole: { name: "foreman", sha: "c".repeat(40), promptHash: "h" },
      }),
    ];
    for (const run of runs) {
      saveRun(w.sql, run, true);
      const authorization = `Bearer ${(await issueSessionToken(key, "acme", run)).token}`;
      const headers = { authorization, cookie: "" };
      for (const verb of ["gate-override", "override-gate"] as const) {
        const body = verb === "override-gate" ? said({}) : undefined;
        expect((await w.send(verb, { headers, body })).status).toBe(401);
        const path = `/api/runs/${w.record.id}/${verb}`;
        const request = new Request(`${BOARD}/acme${path}`, { headers: { authorization } });
        const deps = { app, presence: () => w.object, now: Date.now };
        const answer = await serveSessionApi("acme", request, path, deps);
        expect(answer.status).toBe(403);
        expect(await answer.json()).toEqual({ error: "a session token reaches only the message API" });
      }
    }
    expect(w.events()).toEqual([]);
  });

  test("the person is the signed-in account's stored profile, never what the body names", async () => {
    const w = await overrideWorld();
    const shown = (await w.send("gate-override")).body;
    const agent = "reviewer:anthropic:claude:model-a:managed";
    const forged = said(shown, { userId: 9, person: agent, by: agent, agentProfile: agent, ownRun: false });
    expect((await w.send("override-gate", { body: forged })).status).toBe(200);
    expect(w.events()[0]!.actor.profile_id).toBe(w.kv.get("github-profile:42") as string);
    expect(w.events()[0]!.actor.agent_profile_id).toBeNull();
    expect(w.events()[0]!.detail.own_run).toBe(true);
  });

  test("an account with no person profile is refused at the preview and at the record", async () => {
    await refused(await overrideWorld("human", { profile: false }), 403, "no profile for you");
  });

  test("the object records only for a stored person profile", async () => {
    const w = await overrideWorld();
    const unknown = await w.post({ userId: 99 });
    expect(unknown).toMatchObject({ status: 409, body: { error: expect.stringContaining("no person profile") } });
    w.kv.delete(`profile:${String(w.kv.get("github-profile:42"))}`);
    const gone = await w.post();
    expect(gone).toMatchObject({ status: 409, body: { error: expect.stringContaining("no person profile") } });
    expect(w.events()).toEqual([]);
  });

  test("the object checks every value that would go into the event", async () => {
    const w = await overrideWorld();
    for (const [wrong, says] of [
      [{ reasonCategory: "because" }, "reason category"],
      [{ headSha: "my secret" }, "commit SHA"],
      [{ patchIdentity: "my secret" }, "patch identity"],
      [{ patchIdentity: "wbdiff-v1:sha256:secret" }, "patch identity"],
      [{ patchIdentity: `wbdiff-v9:sha256:${"a".repeat(64)}` }, "patch identity"],
      [{ why: " " }, "why is 1 to"],
      [{ why: "x".repeat(201) }, "why is 1 to"],
    ] as const) {
      const got = await w.post(wrong);
      expect(got).toMatchObject({ status: 409, body: { error: expect.stringContaining(says) } });
    }
    expect(w.events()).toEqual([]);
  });

  test("a sign-in with no account ID is refused", async () => {
    const w = await overrideWorld();
    const got = await w.send("gate-override", { cookie: await w.cookie(null) });
    expect(got).toMatchObject({ status: 403, body: { error: "sign out and in again to record an override" } });
  });

  test("a role taken away during the reads records nothing", async () => {
    const w = await overrideWorld();
    const body = said((await w.send("gate-override")).body);
    let reads = 0;
    w.gh.onPermission = () => {
      if (++reads === 2) w.gh.permission = { permission: "read", role_name: "read" };
    };
    expect((await w.send("override-gate", { body })).status).toBe(403);
    expect(reads).toBe(2);
    expect(w.events()).toEqual([]);
  });

  test("the object takes only a positive whole account ID", async () => {
    const w = await overrideWorld();
    const profile = w.kv.get("github-profile:42");
    for (const userId of ["42", 0, -1, 1.5]) {
      w.kv.set(`github-profile:${userId}`, profile);
      const got = await w.post({ userId });
      expect(got).toMatchObject({ status: 409, body: { error: expect.stringContaining("account ID") } });
    }
    expect(w.events()).toEqual([]);
  });

  test("someone without write learns nothing about the decision", async () => {
    const w = await overrideWorld("merge");
    w.gh.permission = { permission: "read", role_name: "read" };
    await refused(w, 403, "needs write");
  });

  test("less than write, or an answer about another account, is refused, also after the preview", async () => {
    const w = await overrideWorld();
    const shown = (await w.send("gate-override")).body;
    w.gh.permission = { permission: "read", role_name: "triage" };
    await refused(w, 403, "needs write");
    expect((await w.send("override-gate", { body: said(shown) })).status).toBe(403);
    w.gh.permission = { permission: "write", role_name: "write" };
    w.gh.userId = 7;
    await refused(w, 403, "needs write");
  });

  test("a request that is not from the page is refused", async () => {
    const w = await overrideWorld();
    const body = said((await w.send("gate-override")).body);
    expect((await w.send("gate-override", { headers: { "x-wboard-token": "no" } })).status).toBe(403);
    for (const headers of <Record<string, string>[]>[
      { "x-wboard-token": "no" },
      { origin: "https://evil.test" },
      { "content-type": "text/plain" },
    ])
      expect((await w.send("override-gate", { headers, body })).status).toBe(403);
    expect(w.events()).toEqual([]);
  });
});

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

test("an override applies only where both its head and its patch still hold", () => {
  const override = { seq: 2, decisionSeq: 1, by: "p", reasonCategory: "other" as const, at: 0 };
  const named = { ...override, headSha: "a", patchIdentity: "x", unreviewedHead: false as const };
  expect(overrideApplies(named, { headSha: "a", patchIdentity: "x" })).toBe(true);
  expect(overrideApplies(named, { headSha: "b", patchIdentity: "x" })).toBe(false);
  expect(overrideApplies(named, { headSha: "a", patchIdentity: "y" })).toBe(false);
});

test("only the schema, the store and its route know the event, so nothing can merge on it", async () => {
  const found: string[] = [];
  for await (const file of new Bun.Glob("src/**/*.{ts,html}").scan(".")) {
    const text = await Bun.file(file).text();
    if (/gate_overridden|override-store/.test(text)) found.push(file.replaceAll("\\", "/"));
  }
  expect(found.sort()).toEqual([
    "src/core/log/enums.ts",
    "src/core/log/schema.ts",
    "src/worker/override-route.ts",
    "src/worker/override-store.ts",
  ]);
});
