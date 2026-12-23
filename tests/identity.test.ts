import { HOST_ADAPTER } from "@/backend/host-adapter.ts";
import type { BackendAdapter } from "@/backend/contract.ts";
import { newRecord } from "@/backend/records.ts";
import { startReview } from "@/backend/review-policy/reviewer.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { internalFor } from "@/worker/internal.ts";
import { RunStore } from "@/worker/runs.ts";
import { RUNS_PATH } from "@/worker/runs-route.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { reviewed } from "./fixtures/review-acting.ts";
import { PR } from "./fixtures/review-world.ts";
import { expect, spyOn, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { personOf, samePerson, startedRun } from "@/core/scm/person.ts";
import { groupByTask, type SessionSpend } from "@/core/spend.ts";
import { githubIdentity } from "@/core/scm/github.ts";
import { identityOfAccount, profileFor } from "@/worker/profile.ts";
import { createRunTables, saveRun } from "@/worker/run-tables.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { ORG_HEADER } from "@/worker/route.ts";
import { SPEND_PATH, SpendStore } from "@/worker/spend.ts";
import { PROFILE, session, spent } from "./fixtures/run-world.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const ADA = githubIdentity(PROFILE, 42);
const ELSEWHERE = { ...ADA, provider: { kind: "gitlab", instance: "gitlab.com" } };

const kv = () => {
  const values = new Map<string, unknown>();
  return {
    values,
    get: <T>(k: string) => values.get(k) as T,
    put: (k: string, v: unknown) => void values.set(k, v),
    delete: (k: string) => values.delete(k),
  };
};

/** objectOn is the org's Durable Object on a real table and KV. */
function objectOn(sql: ReturnType<typeof memorySql>, storage: ReturnType<typeof kv>) {
  const values = { sql, transactionSync: sql.transactionSync, kv: storage, setAlarm() {}, deleteAlarm() {} };
  const state = { storage: values, getWebSockets: () => [] } as unknown as DurableObjectState;
  return new PresenceObject(state, { SESSION_SECRET: "ef".repeat(32) });
}

/** stores keeps spend on a real table, naming accounts from `storage`, and reads back every stored row. */
function stores(storage = kv()) {
  const sql = memorySql();
  const spend = new SpendStore(sql, Date.now, undefined, storage);
  const unnamed = new SpendStore(sql);
  const rows = () =>
    sql
      .exec("SELECT detail FROM spend ORDER BY rowid")
      .toArray()
      .map((r) => JSON.parse(String(r.detail))) as SessionSpend[];
  return { sql, spend, unnamed, rows, storage };
}

const centsOf = (rows: SessionSpend[], who = personOf({ userId: 42 })) =>
  rows.filter((row) => samePerson(personOf(row), who)).reduce((sum, row) => sum + row.cents, 0);

test("an old and a new spend row of one person add up, a renamed login too (#250)", () => {
  const { spend, unnamed, rows, storage } = stores();
  unnamed.record(spent({ session: "old", cents: 3 }));
  const before = profileFor(storage, { userId: 42, login: "ada" });
  spend.record(spent({ session: "new", cents: 4, login: "ada-renamed" }));
  const [old, fresh] = rows();
  expect(old!.identity).toBeUndefined();
  expect(fresh!.identity).toEqual(githubIdentity(before.id, 42));
  expect(centsOf(rows())).toBe(7);
  expect(profileFor(storage, { userId: 42, login: "ada-renamed" }).id).toBe(before.id);
});

test("a later reading never adds an identity to a row stored without one (#250)", () => {
  const { spend, unnamed, rows, storage } = stores();
  unnamed.record(spent({ cents: 3 }));
  profileFor(storage, { userId: 42, login: "ada" });
  spend.record(spent({ cents: 5 }));
  expect(rows()).toEqual([expect.not.objectContaining({ identity: expect.anything() })]);
});

test("the same number at another provider is another person (#250)", () => {
  const mine = spent({ cents: 3 });
  const theirs = spent({ session: "other", cents: 4, identity: ELSEWHERE });
  const otherKind = { ...ADA, provider: { kind: "gitlab", instance: "github.com" } };
  expect(samePerson(personOf(mine), personOf({ userId: 42, identity: otherKind }))).toBe(false);
  expect(centsOf([mine, theirs])).toBe(3);
  expect(centsOf([mine, theirs], personOf(theirs))).toBe(4);
  const selfHosted = { ...ADA, provider: { kind: "github", instance: "git.example.com" } };
  expect(samePerson(personOf(mine), personOf({ userId: 42, identity: selfHosted }))).toBe(false);
});

test("a person from before keeps their profile ID, and a card shows no identity (#250)", () => {
  const storage = kv();
  storage.values.set("github-profile:42", PROFILE);
  expect(profileFor(storage, { userId: 42, login: "ada" }).id).toBe(PROFILE);
  expect(identityOfAccount(storage, 42)).toEqual(ADA);
  expect(identityOfAccount(storage, 43)).toBeUndefined();
  const line = [...groupByTask([spent({ identity: ADA })]).values()][0]!.sessions[0]!;
  expect("identity" in line).toBe(false);
});

test("a later reading keeps the identity the row was first stored with (#250)", () => {
  const { spend, rows, storage } = stores();
  profileFor(storage, { userId: 42, login: "ada" });
  spend.record(spent({ cents: 3 }));
  const first = rows()[0]!.identity;
  storage.values.clear();
  spend.record(spent({ cents: 5 }));
  expect(rows()[0]).toMatchObject({ cents: 5, identity: first });
});

test("a new run is stamped by account, and updating an old run adds nothing (#250)", () => {
  const storage = kv();
  const sql = memorySql();
  const old = new RunStore(sql);
  old.add(session({ id: "ws_old", intentKey: "old" }));
  storage.values.set("github-profile:42", PROFILE);
  const stamping = new RunStore(sql, Date.now, undefined, undefined, undefined, storage);
  stamping.add(session());
  stamping.update("ws_old", { move: { state: "running" } });
  expect(stamping.get("ws_1")!.identity).toEqual(ADA);
  expect(stamping.get("ws_old")!.identity).toBeUndefined();
});

test("each kind of review run names its pilot: reviewer, fixer, and a restarted review (#250)", async () => {
  const named = { identity: { account: "42", profile: "prof_ada" } };
  const r = await reviewed();
  r.say("fake_2", "iterate", "x must be 2");
  await syncOrg(r.deps);
  expect(r.reviewers()[0]).toMatchObject(named);
  expect(r.fixers()[0]).toMatchObject(named);
  const other = await reviewed();
  const first = other.reviewers()[0]!;
  other.store.update(first.id, { move: { state: "failed", endedBy: "adapter" } });
  await startReview(other.deps, other.store.get(other.writer.id)!, PR, other.store.get(first.id));
  const again = other.reviewers().find((run) => run.retryOf === first.id);
  expect(again).toMatchObject(named);
});

test("a host Start through the org's object names its pilot on the run (#250)", async () => {
  const sql = memorySql();
  const storage = kv();
  const object = objectOn(sql, storage);
  const internal = internalFor("acme", object);
  const adapter = { id: HOST_ADAPTER, capabilities: new FakeAdapter().capabilities } as BackendAdapter;
  const intent = { pilot: { userId: 42, login: "ada" }, task: "acme/app#7", model: "claude-sonnet-5-5" };
  const run = newRecord({ ...intent, payer: "personal" }, adapter, Date.now());
  const result = await internal.start({ run, models: [intent.model] });
  if (!("session" in result)) throw new Error(result.kind);
  const stored = await internal.get(result.session.id);
  expect(stored).toMatchObject({ kind: "local", identity: { account: "42", profile: stored!.profile } });
});

test("the card data members read holds no identity (#250)", async () => {
  const sql = memorySql();
  const object = objectOn(sql, kv());
  createRunTables(sql);
  const ended = { state: "completed" as const, endedAt: Date.now(), startedAt: Date.now() - 1000, identity: ADA };
  saveRun(sql, session({ ...ended, legacy: false }), true);
  const review = { pullRequest: PR, round: 1, writer: "ws_1" };
  saveRun(sql, session({ id: "ws_2", intentKey: "r", startedAt: Date.now(), identity: ADA, review }), true);
  const url = `https://presence.internal${SPEND_PATH}sessions`;
  const headers = { [ORG_HEADER]: "acme" };
  await object.fetch(
    new Request(url, { method: "PUT", headers, body: JSON.stringify(spent({ identity: ADA, startedAt: Date.now() })) }),
  );
  for (const path of [`${SPEND_PATH}sessions`, `${RUNS_PATH}?reviews`, `${RUNS_PATH}?evidence`]) {
    const answer = await object.fetch(new Request(`https://presence.internal${path}`, { headers }));
    const text = await answer.text();
    expect([path, text.includes("acme/app")]).toEqual([path, true]);
    expect(text).not.toMatch(/"identity"|"account"/);
  }
});

test("the org's object stamps the spend it is sent (#250)", async () => {
  const sql = memorySql();
  const storage = kv();
  storage.values.set("github-profile:42", PROFILE);
  const object = objectOn(sql, storage);
  const headers = { [ORG_HEADER]: "acme" };
  const url = `https://presence.internal${SPEND_PATH}sessions`;
  const put = await object.fetch(new Request(url, { method: "PUT", headers, body: JSON.stringify(spent()) }));
  expect(put.status).toBe(204);
  const [row] = sql.exec("SELECT detail FROM spend").toArray();
  expect(JSON.parse(String(row!.detail)).identity).toEqual(ADA);
});

test("a waiver and an override ask one question about who started a run (#250)", () => {
  expect(startedRun(session(), 42)).toBe(true);
  expect(startedRun(session({ identity: ADA }), 42)).toBe(true);
  expect(startedRun(session({ identity: ADA }), 43)).toBe(false);
  expect(startedRun(session({ identity: ELSEWHERE }), 42)).toBe(false);
});

test("a profile lookup that throws costs no run and no spend row (#250)", () => {
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  const broken = {
    ...kv(),
    get: () => {
      throw new Error("ada's key is unreadable");
    },
  };
  const { spend, rows } = stores(broken);
  spend.record(spent());
  const store = new RunStore(memorySql(), Date.now, undefined, undefined, undefined, broken);
  store.add(session());
  expect(rows()).toHaveLength(1);
  expect(rows()[0]!.identity).toBeUndefined();
  expect(store.get("ws_1")!.identity).toBeUndefined();
  expect(warned.mock.calls).toHaveLength(2);
  expect(JSON.stringify(warned.mock.calls)).not.toMatch(/ada|42/);
  warned.mockRestore();
});
