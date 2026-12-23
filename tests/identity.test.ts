import { expect, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { personOf, samePerson } from "@/core/scm/person.ts";
import { groupByTask, type SessionSpend } from "@/core/spend.ts";
import { githubIdentity } from "@/core/scm/github.ts";
import { identityOfAccount, profileFor } from "@/worker/profile.ts";
import { createRunTables, readRuns, saveRun } from "@/worker/run-tables.ts";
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

test("a new run names its pilot's identity, and updating an old run adds none (#250)", () => {
  const sql = memorySql();
  createRunTables(sql);
  saveRun(sql, session({ profile: PROFILE }), true);
  saveRun(sql, session({ id: "ws_2", intentKey: "two" }), true);
  saveRun(sql, session({ id: "ws_2", intentKey: "two", profile: PROFILE, state: "running" }), false);
  const [named, old] = readRuns(sql, "1 = 1", []);
  expect(named!.identity).toEqual(ADA);
  expect(old!.identity).toBeUndefined();
});

test("the org's object stamps the spend it is sent (#250)", async () => {
  const sql = memorySql();
  const storage = kv();
  storage.values.set("github-profile:42", PROFILE);
  const state = { storage: { sql, transactionSync: sql.transactionSync, kv: storage }, getWebSockets: () => [] };
  const object = new PresenceObject(state as unknown as DurableObjectState);
  const headers = { [ORG_HEADER]: "acme" };
  const url = `https://presence.internal${SPEND_PATH}sessions`;
  const put = await object.fetch(new Request(url, { method: "PUT", headers, body: JSON.stringify(spent()) }));
  expect(put.status).toBe(204);
  const [row] = sql.exec("SELECT detail FROM spend").toArray();
  expect(JSON.parse(String(row!.detail)).identity).toEqual(ADA);
});
