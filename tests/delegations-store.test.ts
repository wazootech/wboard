import { expect, test } from "bun:test";
import { project, projectionOf } from "@/core/delegation/project.ts";
import { signatureOf, signingKey, termsHash } from "@/core/delegation/sign.ts";
import type { Delegation, DelegationId, DelegationTerms } from "@/core/delegation/types.ts";
import { EventLog } from "@/worker/event-log.ts";
import { DelegationEvents } from "@/worker/delegation-events.ts";
import { DelegationStore } from "@/worker/delegations.ts";
import { NOW } from "./fixtures/event-draft.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const ADA = "prof_00000000-0000-4000-8000-000000000042";
const BOB = "prof_00000000-0000-4000-8000-000000000043" as const;
const KEY = signingKey("test-secret");
const BITS = { edit: true, shell: false, network: false, externalWrite: true, merge: false };

const terms = (over: Partial<DelegationTerms> = {}): DelegationTerms => ({
  workItem: "acme/app#7",
  repo: "acme/app",
  payer: { value: { payer: "org", owner: "org" }, layer: "shipped-default" },
  budgetCeilingCents: { value: 500, layer: "shipped-default" },
  expiresAt: { value: NOW + 3_600_000, layer: "shipped-default" },
  maxWriteRuns: { value: 3, layer: "shipped-default" },
  bits: { value: BITS, layer: "shipped-default" },
  model: { value: { allow: ["model-a", "model-b"], chosen: "model-a" }, layer: "shipped-default" },
  definitionHash: null,
  sourceHashes: null,
  envelopeHash: null,
  fallbackPayers: [],
  secretNames: [],
  exitPredicate: null,
  ...over,
});

let counter = 0;
function make(over: Partial<Delegation> = {}, t: DelegationTerms = terms()): Delegation {
  counter += 1;
  const id = `dlg_${counter}` as DelegationId;
  const base = {
    org: "acme",
    id,
    delegator: (over.delegator ?? ADA) as Delegation["delegator"],
    termsHash: termsHash(t),
  };
  return {
    ...base,
    status: "draft",
    kind: "self",
    granted: t,
    effective: t,
    signature: signatureOf(KEY, base),
    parent: null,
    intentKey: `intent-${counter}`,
    ...over,
  };
}

function world(clock = { now: NOW }) {
  const sql = memorySql();
  const log = new EventLog(
    sql,
    () => "acme",
    () => clock.now,
  );
  const store = new DelegationStore(sql, new DelegationEvents(log), KEY, () => clock.now);
  const kinds = () => log.range(0, 100).map((event) => event.kind);
  return { store, log, kinds, clock };
}

test("a self-delegation is granted with one event, and a repeat of its intent returns the first", () => {
  const { store, kinds } = world();
  const d = make();
  const granted = store.grant(d, ADA);
  expect(granted.status).toBe("granted");
  expect(granted.grantedBy).toBe(ADA);
  expect(store.grant({ ...d, id: "dlg_other" }, ADA).id).toBe(d.id);
  expect(kinds()).toEqual(["delegation_granted"]);
});

test("a spawned draft is inert until confirmed, and confirming logs the confirmation then the grant", () => {
  const { store, kinds } = world();
  const d = make({ kind: "spawned" });
  expect(store.draft(d).status).toBe("draft");
  expect(() => store.guard(d.id)).toThrow("draft");
  store.grant(d, BOB);
  expect(store.guard(d.id).grantedBy).toBe(BOB);
  expect(kinds()).toEqual(["delegation_draft_created", "delegation_confirmed", "delegation_granted"]);
});

test("a tampered or unsigned delegation is refused before anything is written", () => {
  const { store, kinds } = world();
  const d = make();
  const wide = terms({ budgetCeilingCents: { value: 99_999, layer: "one-run" } });
  expect(() => store.grant({ ...d, granted: wide, effective: wide }, ADA)).toThrow("signature");
  expect(() => store.grant({ ...d, signature: "00" }, ADA)).toThrow("signature");
  expect(kinds()).toEqual([]);
});

test("a body that widens only `effective`, or carries later state, is stored as granted", () => {
  const { store } = world();
  const d = make();
  const wide = terms({ budgetCeilingCents: { value: 99_999, layer: "one-run" } });
  const parked = { at: 1, binding: "ceiling" as const, decision: "narrow" as const };
  const stored = store.grant({ ...d, effective: wide, parked, supersededBy: "dlg_x" as DelegationId }, ADA);
  expect(stored.effective.budgetCeilingCents.value).toBe(500);
  expect(stored.parked).toBeUndefined();
  expect(stored.supersededBy).toBeUndefined();
  expect(store.guard(d.id).effective.budgetCeilingCents.value).toBe(500);
});

test("a model allowlist too long to log is refused with a clear reason before anything is written", () => {
  const { store, kinds } = world();
  const allow = Array.from({ length: 12 }, (_, i) => `model-name-number-${i}`);
  const long = terms({ model: { value: { allow, chosen: allow[0] as string }, layer: "person" } });
  expect(() => store.grant(make({}, long), ADA)).toThrow("allowlist");
  expect(kinds()).toEqual([]);
});

test("a store with no signing key refuses to draft, grant, or guard", () => {
  const sql = memorySql();
  const log = new EventLog(
    sql,
    () => "acme",
    () => NOW,
  );
  const store = new DelegationStore(sql, new DelegationEvents(log), null, () => NOW);
  expect(() => store.grant(make(), ADA)).toThrow("SESSION_SECRET");
  expect(() => store.draft(make())).toThrow("SESSION_SECRET");
});

test("narrowing applies in place and logs once; widening is refused and logs nothing", () => {
  const { store, kinds } = world();
  const d = store.grant(make(), ADA);
  const narrowed = store.narrow(d.id, { term: "budgetCeilingCents", to: 200, by: ADA as never });
  expect(narrowed.effective.budgetCeilingCents.value).toBe(200);
  expect(narrowed.granted.budgetCeilingCents.value).toBe(500);
  expect(() => store.narrow(d.id, { term: "budgetCeilingCents", to: 300, by: ADA as never })).toThrow("widen");
  expect(() => store.narrow(d.id, { term: "bits", to: { ...BITS, shell: true }, by: ADA as never })).toThrow(
    "widening",
  );
  expect(kinds()).toEqual(["delegation_granted", "delegation_narrowed"]);
});

test("a parked delegation refuses runs, and only a narrowing that clears the binding limit returns it", () => {
  const { store } = world();
  const d = store.grant(make(), ADA);
  store.park(d.id, "ceiling");
  expect(() => store.guard(d.id)).toThrow("parked");
  expect(() => store.park(d.id, "ceiling")).toThrow("cannot be parked");
  store.narrow(d.id, { term: "maxWriteRuns", to: 1, by: ADA as never });
  expect(() => store.guard(d.id)).toThrow("parked");
  store.narrow(d.id, { term: "budgetCeilingCents", to: 100, by: ADA as never }, true);
  expect(store.guard(d.id).status).toBe("granted");
});

test("superseding links both ways in one transaction, and a closed delegation cannot be superseded", () => {
  const { store, kinds } = world();
  const old = store.grant(make(), ADA);
  const next = store.grant(make({ supersedes: old.id }), ADA);
  expect(store.get(old.id)?.supersededBy).toBe(next.id);
  expect(store.get(old.id)?.status).toBe("superseded");
  expect(store.get(next.id)?.supersedes).toBe(old.id);
  expect(() => store.grant(make({ supersedes: old.id }), ADA)).toThrow("superseded");
  expect(kinds()).toEqual(["delegation_granted", "delegation_superseded", "delegation_granted"]);
});

test("a retraction records who and when, refuses runs, and leaves history readable", () => {
  const clock = { now: NOW };
  const { store, log } = world(clock);
  const d = store.grant(make(), ADA);
  clock.now += 5;
  store.retract(d.id, BOB, "x".repeat(300));
  expect(store.get(d.id)?.retracted).toEqual({ at: NOW + 5, by: BOB, reason: "x".repeat(200) });
  expect(() => store.guard(d.id)).toThrow("retracted");
  expect(() => store.retract(d.id, BOB, "again")).toThrow("cannot be retracted");
  expect(store.forTask("acme/app#7")).toHaveLength(1);
  const event = log.range(0, 10).at(-1);
  expect(event?.terminal_code).toBe("retracted");
  expect(event?.actor.profile_id).toBe(BOB);
});

test("expiry fails closed at expiresAt exactly and logs once", () => {
  const clock = { now: NOW };
  const { store, kinds } = world(clock);
  const d = store.grant(make(), ADA);
  clock.now = d.effective.expiresAt.value - 1;
  expect(store.guard(d.id).status).toBe("granted");
  clock.now = d.effective.expiresAt.value;
  expect(() => store.guard(d.id)).toThrow("expired");
  store.sweep();
  expect(store.get(d.id)?.status).toBe("expired");
  expect(kinds().filter((kind) => kind === "delegation_expired")).toHaveLength(1);
});

test("the log alone rebuilds every delegation's state to equal the live cache", () => {
  const clock = { now: NOW };
  const { store, log } = world(clock);
  const a = store.grant(make(), ADA);
  store.narrow(a.id, { term: "model", to: { allow: ["model-b"], chosen: "model-b" }, by: ADA as never });
  store.narrow(a.id, { term: "bits", to: { ...BITS, edit: false }, by: ADA as never });
  const b = store.grant(make({ supersedes: a.id }), ADA);
  store.park(b.id, "session-cap", "retract");
  store.narrow(b.id, { term: "maxWriteRuns", to: 1, by: ADA as never });
  store.retract(b.id, ADA, "done");
  const c = store.grant(make({ delegator: BOB }), BOB);
  store.retract(c.id, BOB, "no");
  const draft = store.draft(make({ kind: "spawned" }));
  const dropped = store.draft(make({ kind: "spawned" }));
  store.retract(dropped.id, ADA, "never mind");
  const confirmed = store.draft(make({ kind: "spawned" }));
  store.grant(confirmed, BOB);
  store.retract(confirmed.id, BOB, "done");
  const short = store.grant(make({}, terms({ expiresAt: { value: NOW + 10, layer: "person" } })), ADA);
  clock.now = NOW + 20;
  store.sweep();
  const ids = [a.id, b.id, c.id, draft.id, dropped.id, confirmed.id, short.id];
  const rebuilt = project(log.range(0, 200));
  expect(Object.keys(rebuilt).sort()).toEqual([...ids].sort());
  for (const id of ids) expect(rebuilt[id]).toEqual(projectionOf(store.get(id) as Delegation));
  expect(rebuilt[confirmed.id]?.delegator).toBe(ADA);
  expect(rebuilt[confirmed.id]?.grantedBy).toBe(BOB);
  expect(rebuilt[short.id]?.status).toBe("expired");
});

test("a failed append rolls the change back", () => {
  const { store, log } = world();
  const d = store.grant(make(), ADA);
  const append = log.append.bind(log);
  log.append = () => {
    throw new Error("log full");
  };
  expect(() => store.park(d.id, "ceiling")).toThrow("log full");
  log.append = append;
  expect(store.get(d.id)?.status).toBe("granted");
});
