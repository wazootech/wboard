import { Glob } from "bun";
import { describe, expect, test } from "bun:test";
import { gate, type PullFacts } from "@/backend/review-policy/gate.ts";
import { DEFAULT_ALWAYS_HUMAN } from "@/backend/review-policy/defaults.ts";
import { DEFAULT_REVIEW_POLICY } from "@/backend/review-policy/policy.ts";
import { signingKey } from "@/core/delegation/sign.ts";
import { settlementFor } from "@/core/seal/gate-input.ts";
import {
  MAX_WAIVER_MS,
  type SettlementWaiver,
  signWaiver,
  toSealWaiver,
  type UnsignedWaiver,
  verifiedWaiver,
  waiverCovers,
  waiverKey,
  waiverProblem,
} from "@/core/seal/waiver.ts";
import { genesisHash } from "@/core/log/hash.ts";
import { verifyRange } from "@/core/log/verify.ts";
import { REDACTED, redact } from "@/worker/redact.ts";
import { EventLog } from "@/worker/event-log.ts";
import { saveRun } from "@/worker/run-tables.ts";
import { reviewEvents } from "@/worker/review-events.ts";
import { WaiverEvents } from "@/worker/waiver-events.ts";
import { WaiverStore } from "@/worker/waiver-store.ts";
import { NOW } from "./fixtures/event-draft.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { session } from "./fixtures/run-world.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";

const SECRET = "test-secret";
const KEY = waiverKey(SECRET);
const PERSON = "prof_00000000-0000-0000-0000-000000000001";
const IDENTITY = "wbdiff-v1:sha256:aa";
const HEAD = "a".repeat(40);

const base = (over: Partial<UnsignedWaiver> = {}): UnsignedWaiver => ({
  id: "waiver_1",
  org: "acme",
  runId: "ws_1",
  sealId: "seal_1",
  patchIdentity: IDENTITY,
  headSha: HEAD,
  scopes: ["o/r"],
  supersedes: 0,
  waivedBy: PERSON,
  reasonCategory: "capture_unavailable",
  why: "checked the diff by hand",
  signedAt: NOW,
  expiresAt: NOW + 1000,
  ...over,
});
const signed = (over: Partial<UnsignedWaiver> = {}) => signWaiver(KEY, base(over));
const target = { sealId: "seal_1", unsettled: ["o/r"], patchIdentity: IDENTITY };

describe("a signed waiver", () => {
  test("verifies, and any changed field breaks it", () => {
    const w = signed();
    expect(verifiedWaiver(KEY, w)).toBe(true);
    for (const bad of [{ scopes: ["x/y"] }, { expiresAt: NOW + 5 }, { patchIdentity: "wbdiff-v1:sha256:bb" }])
      expect(verifiedWaiver(KEY, { ...w, ...bad })).toBe(false);
  });

  test("the waiver key and the delegation key do not sign for each other", () => {
    expect(verifiedWaiver(signingKey(SECRET), signed())).toBe(false);
    expect(waiverKey(SECRET)).not.toEqual(signingKey(SECRET));
  });

  test("covers only the exact patch, seal, every unsettled scope, and before expiry", () => {
    const w = signed();
    expect(waiverCovers(w, target, NOW)).toBe(true);
    expect(waiverCovers(w, { ...target, patchIdentity: "wbdiff-v1:sha256:bb" }, NOW)).toBe(false);
    expect(waiverCovers(w, { ...target, patchIdentity: null }, NOW)).toBe(false);
    expect(waiverCovers(w, { ...target, sealId: "seal_2" }, NOW)).toBe(false);
    expect(waiverCovers(w, { ...target, unsettled: ["o/r", "o/lib"] }, NOW)).toBe(false);
    expect(waiverCovers(w, target, NOW + 1000)).toBe(false);
    expect(waiverCovers(signed({ waivedBy: "agent_1" }), target, NOW)).toBe(false);
  });

  test("is refused when expired, over 7 days, or unbound", () => {
    expect(waiverProblem(signed(), NOW)).toBeUndefined();
    expect(waiverProblem(signed({ expiresAt: NOW - 1 }), NOW)).toContain("expired");
    expect(waiverProblem(signed({ expiresAt: NOW + MAX_WAIVER_MS + 1 }), NOW)).toContain("7 days");
    expect(waiverProblem(signed({ expiresAt: NOW + MAX_WAIVER_MS }), NOW)).toBeUndefined();
    expect(waiverProblem(signed({ patchIdentity: "" }), NOW)).toContain("identity");
    expect(waiverProblem(signed({ waivedBy: "agent_1" }), NOW)).toContain("person");
  });

  test("maps once to the gate function's SealWaiver", () => {
    expect(toSealWaiver(signed())).toEqual({
      repositories: ["o/r"],
      patchIdentity: IDENTITY,
      reason: "checked the diff by hand",
      approver: PERSON,
      expiresAt: NOW + 1000,
    });
  });
});

function world() {
  const sql = memorySql();
  const log = new EventLog(
    sql,
    () => "acme",
    () => NOW,
  );
  const store = new WaiverStore(sql, new WaiverEvents(log), SECRET, () => NOW);
  saveRun(sql, session({ state: "completed", endedBy: "adapter", endedAt: NOW + 500 }), true);
  return { sql, log, store };
}

describe("the waiver store", () => {
  test("records a valid waiver with one event: refs and counts, why as sensitive metadata, no paths", () => {
    const { store, log } = world();
    store.record(signed());
    expect(store.verifiedForRun("ws_1")).toHaveLength(1);
    const [event] = log.range(0, 10);
    expect(event?.kind).toBe("verdict_waiver_recorded");
    expect(event?.actor).toEqual({ kind: "human", profile_id: PERSON, agent_profile_id: null });
    expect(event?.subject.checkpoint_id).toBe("seal_1");
    expect(event?.detail).toMatchObject({ waiver_kind: "settlement", waiver_id: "waiver_1", scopes: 1 });
    expect(event?.sensitive).toEqual({ why: "checked the diff by hand" });
    expect(JSON.stringify(event?.detail)).not.toContain("a.ts");
  });

  test("refuses an agent or malformed profile, a bad signature, a delegation-key signature, and no identity", () => {
    const { store } = world();
    const refused = (w: SettlementWaiver) => expect(() => store.record(w)).toThrow("waiver refused");
    refused(signed({ waivedBy: "agent_1" }));
    refused(signed({ waivedBy: "prof_short" }));
    refused({ ...signed(), signature: "00" });
    refused(signWaiver(signingKey(SECRET), base()));
    refused(signed({ patchIdentity: "" }));
    refused(signed({ expiresAt: NOW - 1 }));
    refused(signed({ expiresAt: NOW + MAX_WAIVER_MS + 1 }));
    expect(store.forRun("ws_1")).toHaveLength(0);
  });

  test("a tombstoned why reads as a placeholder and the chain still verifies", () => {
    const { store, log } = world();
    store.record(signed());
    redact(log, 1, PERSON, "privacy", NOW);
    const events = log.range(0, 10);
    expect(events[0]?.sensitive).toMatchObject({ why: REDACTED });
    expect(verifyRange(events, genesisHash("acme"))).toMatchObject({ ok: true });
  });

  test("rows cannot be updated or deleted, and no source file does", async () => {
    const { store, sql } = world();
    store.record(signed());
    expect(() => sql.exec("UPDATE seal_waivers SET run_id = 'x'")).toThrow("append-only");
    expect(() => sql.exec("DELETE FROM seal_waivers")).toThrow("append-only");
    for await (const path of new Glob("src/**/*.ts").scan(".")) {
      const text = await Bun.file(path).text();
      expect(text, path).not.toMatch(/(UPDATE|DELETE FROM)\s+seal_waivers/);
    }
  });

  test("waiverKey is used only in waiver files", async () => {
    for await (const path of new Glob("src/**/*.ts").scan(".")) {
      if (/waiver/.test(path)) continue;
      expect(await Bun.file(path).text(), path).not.toContain("waiverKey");
    }
  });
});

describe("the gate honors a waiver", () => {
  const open = { ...DEFAULT_REVIEW_POLICY, autoMerge: true, deploys: true, publishes: true };
  const facts = (settlement: PullFacts["settlement"]): PullFacts => ({
    ciGreen: true,
    requiredChecks: 1,
    mergeable: true,
    paths: ["src/a.ts"],
    versionBump: false,
    deploys: false,
    round: 1,
    head: HEAD,
    truncated: false,
    ...(settlement && { settlement }),
  });
  const unsettled = [seal({ scopes: [scope({ status: "missing", failure: "github_unavailable", endRef: HEAD })] })];
  const decide = (seals: ReturnType<typeof seal>[], live: string | null, w = signed()) =>
    gate("merge", facts(settlementFor(seals, HEAD, NOW, { waivers: [w], patchIdentity: live })), open);

  test("a valid waiver opens the gate and names itself; a new push does not", () => {
    const s = settlementFor(unsettled, HEAD, NOW, { waivers: [signed()], patchIdentity: IDENTITY });
    expect(s).toMatchObject({ waived: true, waiverId: "waiver_1" });
    expect(decide(unsettled, IDENTITY).outcome).toBe("merge");
    expect(decide(unsettled, "wbdiff-v1:sha256:bb")).toMatchObject({ outcome: "human" });
    expect(decide(unsettled, null).reason).toContain("evidence_unsettled");
  });

  test("covering only one of two unsettled scopes waives nothing", () => {
    const two = [
      seal({
        scopes: [
          scope({ status: "missing", failure: "github_unavailable", endRef: HEAD }),
          scope({ repository: "o/lib", status: "missing", failure: "github_unavailable", endRef: HEAD }),
        ],
      }),
    ];
    expect(decide(two, IDENTITY).outcome).toBe("human");
    expect(decide(two, IDENTITY, signed({ scopes: ["o/r", "o/lib"] })).outcome).toBe("merge");
  });

  test("a legacy run with no seal is opened by a waiver with no seal id", () => {
    expect(decide([], IDENTITY).outcome).toBe("human");
    expect(decide([], IDENTITY, signed({ sealId: null, scopes: ["o/r"] })).outcome).toBe("merge");
  });

  test("a settled seal merges with no waiver id on the action", () => {
    const settled = [seal({ scopes: [scope({ endRef: HEAD })] })];
    const s = settlementFor(settled, HEAD, NOW, { waivers: [signed()], patchIdentity: IDENTITY });
    expect(s.waiverId).toBeUndefined();
  });

  test("a host run never merges, waived or not: its policy has auto-merge off", () => {
    const waived = settlementFor(unsettled, HEAD, NOW, { waivers: [signed()], patchIdentity: IDENTITY });
    const host = { ...open, autoMerge: false };
    expect(gate("merge", facts(waived), host).outcome).toBe("human");
  });

  test("the gate_decided event carries the waiver id", () => {
    const action = {
      stage: "done" as const,
      claim: "c",
      outcome: "merge" as const,
      reason: "ok",
      at: 1,
      waiverId: "waiver_1",
    };
    const events = reviewEvents(session({}), session({ review: { pullRequest: "p", round: 1, writer: "w", action } }));
    expect(events.find((e) => e.kind === "gate_decided")?.over.detail).toMatchObject({ waiver_id: "waiver_1" });
  });
});

test("waiver files are always human", () => {
  expect(DEFAULT_ALWAYS_HUMAN).toContain("src/worker/waiver-*");
  const facts = { paths: ["src/worker/waiver-store.ts"] };
  const result = gate("merge", { ...facts, ciGreen: true, head: HEAD, round: 1, truncated: false } as PullFacts, {
    ...DEFAULT_REVIEW_POLICY,
    autoMerge: true,
  });
  expect(result.outcome).toBe("human");
});
