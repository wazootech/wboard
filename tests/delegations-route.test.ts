import { expect, test } from "bun:test";
import { signatureOf, signingKey, termsHash } from "@/core/delegation/sign.ts";
import type { Delegation, DelegationId, DelegationTerms } from "@/core/delegation/types.ts";
import { DELEGATIONS_PATH, handleDelegations, openDelegations, sweepDelegations } from "@/worker/delegations-route.ts";
import { EventLog } from "@/worker/event-log.ts";
import { NOW } from "./fixtures/event-draft.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const ADA = "prof_00000000-0000-4000-8000-000000000042" as const;
const BOB = "prof_00000000-0000-4000-8000-000000000043";
const SECRET = "route-secret";

const terms: DelegationTerms = {
  workItem: "acme/app#7",
  repo: "acme/app",
  payer: { value: { payer: "org", owner: "org" }, layer: "shipped-default" },
  budgetCeilingCents: { value: 500, layer: "shipped-default" },
  expiresAt: { value: Date.now() + 3_600_000, layer: "shipped-default" },
  maxWriteRuns: { value: 3, layer: "shipped-default" },
  bits: { value: { edit: true, shell: false, network: false, externalWrite: true, merge: false }, layer: "person" },
  model: { value: { allow: ["model-a"], chosen: "model-a" }, layer: "person" },
  definitionHash: null,
  sourceHashes: null,
  envelopeHash: null,
  fallbackPayers: [],
  secretNames: [],
  exitPredicate: null,
};

function delegation(): Delegation {
  const base = { org: "acme", id: "dlg_route" as DelegationId, delegator: ADA, termsHash: termsHash(terms) };
  const signature = signatureOf(signingKey(SECRET), base);
  return {
    ...base,
    status: "draft",
    kind: "self",
    granted: terms,
    effective: terms,
    signature,
    parent: null,
    intentKey: "i",
  };
}

function world(secret = SECRET) {
  const sql = memorySql();
  const log = new EventLog(
    sql,
    () => "acme",
    () => NOW,
  );
  const store = openDelegations(sql, log, secret);
  const call = (method: string, path: string, body?: unknown) =>
    handleDelegations(
      new Request(`https://do${DELEGATIONS_PATH}${path}`, { method, body: body ? JSON.stringify(body) : undefined }),
      store,
      log,
    );
  return { call };
}

test("a grant, a read, and a rebuild answer over the route", async () => {
  const { call } = world();
  expect((await call("POST", "", { delegation: delegation(), by: ADA })).status).toBe(200);
  expect((await call("GET", "dlg_route")).status).toBe(200);
  const rebuilt = (await (await call("GET", "?rebuild")).json()) as Record<string, { status: string }>;
  expect(rebuilt.dlg_route?.status).toBe("granted");
  expect((await call("GET", "?task=acme/app%237")).status).toBe(200);
});

test("an unknown delegation is a 404 on read and on change, and a bad escape is a refusal, not a crash", async () => {
  const { call } = world();
  expect((await call("GET", "dlg_none")).status).toBe(404);
  expect((await call("PATCH", "dlg_none", { retract: { by: ADA, reason: "x" } })).status).toBe(404);
  expect((await call("GET", "%E0%A4%A")).status).toBe(409);
});

test("only the delegator or an owner narrows, parks, or retracts", async () => {
  const { call } = world();
  await call("POST", "", { delegation: delegation(), by: ADA });
  const narrow = { term: "maxWriteRuns", to: 1 };
  expect((await call("PATCH", "dlg_route", { narrow: { ...narrow, by: BOB } })).status).toBe(409);
  expect((await call("PATCH", "dlg_route", { park: { by: BOB, binding: "ceiling" } })).status).toBe(409);
  expect((await call("PATCH", "dlg_route", { retract: { by: BOB, reason: "x" } })).status).toBe(409);
  expect((await call("PATCH", "dlg_route", { narrow: { term: "repo", to: "x", by: ADA } })).status).toBe(409);
  expect((await call("PATCH", "dlg_route", { narrow: { ...narrow, by: ADA } })).status).toBe(200);
  expect((await call("PATCH", "dlg_route", { retract: { by: BOB, reason: "x", owner: true } })).status).toBe(200);
});

test("a sweep the log refuses is caught, so the alarm does not fail", () => {
  const refusing = {
    sweep: () => {
      throw new Error("the log refused");
    },
  };
  expect(() => sweepDelegations(refusing as never)).not.toThrow();
});

test("with no SESSION_SECRET a grant is refused", async () => {
  const { call } = world("");
  const response = await call("POST", "", { delegation: delegation(), by: ADA });
  expect(response.status).toBe(409);
  expect(JSON.stringify(await response.json())).toContain("SESSION_SECRET");
});
