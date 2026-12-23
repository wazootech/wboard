import { expect, test } from "bun:test";
import { newRecord } from "@/backend/records.ts";
import { type CloudDeps, cloudStart } from "@/hosted/cloud-start.ts";
import { cloudStartWithTerms, cloudTerms } from "@/hosted/cloud-terms.ts";
import type { PersonBindings } from "@/hosted/person-bindings.ts";
import { type Actions, handleAction } from "@/web/actions.ts";
import { startGrant } from "@/worker/start-grant.ts";
import { handleStartGrant } from "@/worker/start-grant-route.ts";
import { startWorld } from "./fixtures/start-world.ts";
import { Said } from "@/core/scm/transient.ts";

const TASK = "acme/app#7";
const MODEL = "claude-sonnet-5-5";
const PILOT = { userId: 42, login: "ada" };
const TOKEN = "tok";

/** boardActions wires the real cloud Start and terms to the route, as the hosted board does. */
function boardActions(deps: CloudDeps, bindings?: PersonBindings): Actions {
  return {
    token: TOKEN,
    runners: async () => [],
    message: async () => {},
    start: (request) => cloudStartWithTerms(deps, bindings, request),
    terms: (request) => cloudTerms(deps, bindings, request),
  };
}

const startRequest = (body: unknown) =>
  new Request("http://wboard.test/api/start", {
    method: "POST",
    headers: { origin: "http://wboard.test", "content-type": "application/json", "x-wboard-token": TOKEN },
    body: JSON.stringify(body),
  });

const termsRequest = (query: string) => new Request(`http://wboard.test/api/start-terms?${query}`);

/** bothPayers is a person who saved their own key as default, in an org that offers either payer. */
const bothPayers = {
  list: async () => ({ default: "anthropic", bindings: [] }),
  orgBindings: async () => ({
    default: null,
    bindings: [
      { id: "org", payer: "org" },
      { id: "anthropic", payer: "personal" },
    ],
  }),
} as unknown as PersonBindings;

test("a cloud POST /api/start without a termsHash answers 400 and starts nothing", async () => {
  const { deps, store } = startWorld();
  const body = { runner: "cloud", task: TASK, harness: MODEL };
  const response = await handleAction(startRequest(body), boardActions(deps));
  expect(response?.status).toBe(400);
  expect(store.forTask(TASK)).toEqual([]);
});

test("a stale hash answers 409 with the new terms, and starts nothing", async () => {
  const { deps, store, delegations } = startWorld();
  const body = { runner: "cloud", task: TASK, harness: MODEL, termsHash: "stale" };
  const response = await handleAction(startRequest(body), boardActions(deps));
  expect(response?.status).toBe(409);
  const reply = (await response?.json()) as { terms: unknown; termsHash: string; changed: string[] };
  expect(reply.terms).toBeDefined();
  expect(reply.termsHash).not.toBe("stale");
  expect(reply.changed).toEqual(["terms"]);
  expect(store.forTask(TASK)).toEqual([]);
  expect(delegations.forTask(TASK)).toEqual([]);
});

test("GET /api/start-terms answers the terms, 400 for a missing field, 404 without terms, and a fix", async () => {
  const { deps } = startWorld();
  const actions = boardActions(deps);
  const ok = await handleAction(
    termsRequest(`runner=cloud&task=${encodeURIComponent(TASK)}&harness=${MODEL}`),
    actions,
  );
  expect(ok?.status).toBe(200);
  expect(await ok?.json()).toMatchObject({ termsHash: expect.any(String), labels: { bits: "supervised" } });
  expect((await handleAction(termsRequest("runner=cloud"), actions))?.status).toBe(400);
  const none = await handleAction(termsRequest("runner=cloud&task=a&harness=b"), { ...actions, terms: undefined });
  expect(none?.status).toBe(404);
  const local = await handleAction(termsRequest(`runner=box&task=${encodeURIComponent(TASK)}&harness=x`), actions);
  expect(await local?.json()).toEqual({ fix: "Only a cloud Start shows terms." });
});

test("a backend failure leaves the delegation granted and the run failed", async () => {
  const { deps, store, delegations } = startWorld();
  deps.adapter.start = async () => {
    throw new Error("backend down");
  };
  await expect(cloudStart(deps, TASK, MODEL)).rejects.toThrow("backend down");
  expect(delegations.forTask(TASK).map((d) => d.status)).toEqual(["granted"]);
  expect(store.forTask(TASK).map((run) => run.state)).toEqual(["failed"]);
});

test("a retry under unchanged terms reuses the delegation: one delegation, two runs", async () => {
  const { deps, store, delegations, now } = startWorld();
  const start = deps.adapter.start.bind(deps.adapter);
  deps.adapter.start = async () => {
    throw new Error("backend down");
  };
  await expect(cloudStart(deps, TASK, MODEL)).rejects.toThrow("backend down");
  deps.adapter.start = start;
  now.at += 120_000; // a new intent window, inside the same hour stamp
  await cloudStart(deps, TASK, MODEL);
  expect(delegations.forTask(TASK)).toHaveLength(1);
  expect(store.forTask(TASK)).toHaveLength(2);
});

test("a reservation the transaction refuses rolls the grant back", async () => {
  const { deps, store, delegations, log } = startWorld();
  store.admit = () => {
    throw new Said("guard says no");
  };
  await expect(cloudStart(deps, TASK, MODEL)).rejects.toThrow("guard says no");
  expect(delegations.forTask(TASK)).toEqual([]);
  expect(log.range(0, 100).some((event) => event.kind === "delegation_granted")).toBe(false);
});

test("a supersedes that is not a delegation ID is refused", () => {
  const { grants, deps } = startWorld();
  const run = newRecord({ pilot: PILOT, task: TASK, model: MODEL, payer: "org" }, deps.adapter, 1);
  const id = `dlg_${crypto.randomUUID()}`;
  for (const supersedes of [5, "", "dlg_1", `x${id}`, `${id}0`, `${id}\n`, "x".repeat(5000)]) {
    const request = { run, models: [MODEL], supersedes } as unknown as Parameters<typeof startGrant>[1];
    expect(() => startGrant(grants, request)).toThrow("supersedes is a delegation ID");
  }
});

test("a non-org payer records the approval with its reason", () => {
  const { grants, deps, store, delegations } = startWorld();
  const run = newRecord({ pilot: PILOT, task: TASK, model: MODEL, payer: "personal" }, deps.adapter, 1);
  const result = startGrant(grants, { run, models: [MODEL], payerReason: "your key pays" });
  expect(result.kind).toBe("new");
  const [granted] = delegations.forTask(TASK);
  const payer = granted?.granted.payer.value;
  expect(payer?.payer).toBe("personal");
  expect(payer?.approval).toMatchObject({ by: store.forTask(TASK)[0]?.profile, reason: "your key pays" });
});

test("handleStartGrant answers each result with its status code", async () => {
  const { grants, deps, store } = startWorld();
  const run = newRecord({ pilot: PILOT, task: TASK, model: MODEL, payer: "org" }, deps.adapter, deps.now());
  const call = (body: unknown, method = "POST") =>
    handleStartGrant(
      new Request("http://x/internal/delegations/start", {
        method,
        body: method === "POST" ? JSON.stringify(body) : undefined,
      }),
      { delegations: grants.delegations, sessions: store, kv: grants.kv, held: () => [] },
      { SESSION_SECRET: "start-secret" },
      "acme",
    );
  expect((await call({}, "GET")).status).toBe(405);
  expect((await call({ run, models: [MODEL], preview: true })).status).toBe(200);
  const preview = (await (await call({ run, models: [MODEL], preview: true })).json()) as { termsHash: string };
  expect((await call({ run, models: [MODEL], termsHash: "stale" })).status).toBe(409);
  expect((await call({ run, models: [MODEL], termsHash: preview.termsHash })).status).toBe(201);
  expect((await call({ run, models: [MODEL], termsHash: preview.termsHash })).status).toBe(200);
  const other = { ...run, intentKey: "other", id: "ws_other" };
  expect((await call({ run: other, models: [MODEL], termsHash: preview.termsHash })).status).toBe(409);
  expect((await call({ run: { ...run, task: "bad" }, models: [MODEL] })).status).toBe(409);
});

test("a switched payer asks before it starts: the terms reply names the switch and nothing is started", async () => {
  const { deps, store, delegations } = startWorld();
  const reply = await cloudTerms(deps, bothPayers, { runner: "cloud", task: TASK, harness: MODEL });
  expect(reply.switched).toEqual(expect.any(String));
  expect(reply.labels?.payer).toBe(reply.switched);
  expect(store.forTask(TASK)).toEqual([]);
  expect(delegations.forTask(TASK)).toEqual([]);
});
