import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { ITEM_KEYS, itemFromFields } from "@/core/scm/event-ref.ts";
import { verifyRange } from "@/core/log/verify.ts";
import { genesisHash } from "@/core/log/hash.ts";
import { authoredPathsHash, contentHashOf } from "@/core/seal/hash.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import { verifiedWaiver, waiverKey } from "@/core/seal/waiver.ts";
import { verdictContentHash } from "@/core/verdict/hash.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { cloudActions } from "@/hosted/start-actions.ts";
import { createPresenceClient, type PresenceClient } from "@/presence/client.ts";
import { loadDelegation } from "@/worker/delegation-rows.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { EventLog } from "@/worker/event-log.ts";
import { createRepositoryTables } from "@/worker/repository-tables.ts";
import { ORG_HEADER } from "@/worker/route.ts";
import { readRuns } from "@/worker/run-tables.ts";
import type { Tally } from "@/worker/verify-route.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";
import { record } from "./verdict-fixture.ts";

const MODEL = "claude-sonnet-5-5";
const APP = "acme/app#7";
const SECRET = "ef".repeat(32);
const PULL = "acme/app#9";
afterEach(() => mock.restore());

let orgs = 0;

/** world is the board's Start over a real PresenceObject, whose GitHub read a test can fail. Each is its own org. */
function world(org = `org-${++orgs}`) {
  const warned: string[] = [];
  spyOn(console, "warn").mockImplementation((line) => void warned.push(String(line)));
  spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    if (path === "/user") return Response.json({ login: "ada", id: 42 });
    if (path.includes("/memberships/")) return Response.json({ role: "admin", state: "active" });
    return new Response(null, { status: 204 });
  }) as typeof fetch);
  const sql = memorySql();
  sql.exec("DELETE FROM delegations");
  const values = new Map<string, unknown>();
  const kv = {
    get: (k: string) => values.get(k),
    put: (k: string, v: unknown) => void values.set(k, v),
    delete: (k: string) => values.delete(k),
    list: ({ prefix }: { prefix: string }) => [...values].filter(([k]) => k.startsWith(prefix)),
  };
  const storage = { sql, transactionSync: sql.transactionSync, kv, setAlarm() {}, deleteAlarm() {} };
  const state = { storage, getWebSockets: () => [] } as unknown as DurableObjectState;
  const object = new PresenceObject(state, { SESSION_SECRET: SECRET });
  const call = async (path: string, body?: unknown, method = body ? "POST" : "GET") => {
    const request = new Request(`https://presence.internal${path}`, {
      method,
      headers: { [ORG_HEADER]: org },
      body: body ? JSON.stringify(body) : undefined,
    });
    const response = await object.fetch(request);
    return { status: response.status, body: (await response.json()) as never };
  };
  const client = createPresenceClient("https://presence.internal", "gh", ((url: string, init?: RequestInit) => {
    const request = new Request(url, init);
    request.headers.set(ORG_HEADER, org);
    return object.fetch(request);
  }) as typeof fetch);
  const presence: PresenceClient = { ...client, runners: async () => [] };
  const github = { fails: false };
  const actions = cloudActions(
    {
      org,
      session: { login: "ada", userId: 42, csrf: "c", accessToken: "gh", expiresAt: Date.now() + 60_000 },
      presence: object,
      fetch: async () => new Response("sources:\n  - project: 1\n"),
      readFactory: async () => ({ found: false }),
      readRepositoryId: async () =>
        github.fails
          ? { ok: false, why: "HTTP 500" }
          : { ok: true, id: "7", name: "acme/app", providerCreatedAt: null },
      cloud: { adapter: new FakeAdapter(), models: async () => ({ models: [{ id: MODEL, name: "Sonnet" }] }) },
    } as unknown as Parameters<typeof cloudActions>[0],
    presence,
  );
  const ask = { runner: "cloud", task: APP, harness: MODEL };
  const preview = async () => (await actions.terms!(ask)) as { termsHash: string };
  const start = async (termsHash?: string, task = APP) => {
    await actions.start({ ...ask, task, ...(termsHash && { termsHash }) });
    return readRuns(sql, "1 = ?", [1]).at(-1)!;
  };
  const events = () => new EventLog(sql, () => org).range(0, 500);
  /** verify is what an org owner's check of every stored hash answers (#496). */
  const verify = async () => {
    const headers = { [ORG_HEADER]: org, authorization: "Bearer owner" };
    const response = await object.fetch(new Request("https://presence.internal/v1/events/verify", { headers }));
    return (await response.json()) as { types: Record<string, Tally>; next: string | null };
  };
  return { sql, call, github, preview, start, events, values, warned, org, verify };
}

type World = ReturnType<typeof world>;

/** write stores a seal, a waiver and a verdict of the run, as the Worker sends them: none names a repository. */
async function write(w: World) {
  const run = await w.start((await w.preview()).termsHash);
  await w.call("/internal/runs/", undefined);
  const one = scope({
    repository: "acme/app",
    status: "error",
    failure: "diff_incomplete",
    authoredPathsHash: authoredPathsHash(["a.ts"]),
    endRef: null,
    patchIdentity: null,
  });
  const made = (id: string, over: Partial<CheckpointSeal> = {}) => {
    const s = seal({ id, org: w.org, runId: run.id, delegationId: run.delegation!, scopes: [one], ...over });
    return { ...s, contentHash: contentHashOf(s) };
  };
  w.sql.exec(
    "UPDATE sessions SET state = 'completed', detail = json_set(detail, '$.state', 'completed', '$.endedAt', ?)",
    Date.now(),
  );
  const stored = await w.call("/internal/seals/", made("seal_1", { capturedAt: Date.now() }));
  return { run, one, made, sealed: stored.body as CheckpointSeal };
}

const verdictOf = (w: World, run: string, over: Partial<VerdictRecord> = {}) => {
  const given = record({ org: w.org, workItem: APP, pullRequest: PULL, authorRunId: run as never, ...over });
  return { ...given, id: `vrd_${verdictContentHash(given)}` as VerdictRecord["id"] };
};
const append = async (w: World, given: VerdictRecord) =>
  (
    await w.call("/internal/verdicts/", {
      record: given,
      context: { definitionHash: null, sourceHashes: [], envelopeHashes: [] },
    })
  ).body as VerdictRecord;

const waive = async (w: World, run: string, sealId: string) =>
  (
    await w.call(`/internal/seals/${run}/waiver`, {
      userId: 42,
      sealId,
      patchIdentity: "wbdiff-v1:sha256:aa",
      headSha: "a".repeat(40),
      scopes: ["acme/app"],
      reasonCategory: "other",
      why: "because",
      withdrawn: [],
    })
  ).body as { scopeRefs?: object[]; signature: string };

/** whole checks that the log verifies and that each delegation rebuilds to what its row projects. */
async function whole(w: World) {
  const events = w.events();
  expect(verifyRange(events, genesisHash(w.org))).toMatchObject({ ok: true });
  for (const kind of ["delegations", "verdicts", "seals"])
    expect((await w.call(`/internal/${kind}/?rebuild`)).status).toBe(200);
}

describe("a record takes its reference from its run's row (#250)", () => {
  test("delegation, run events, seal, waiver and verdict all carry the same repository", async () => {
    const w = world();
    const { run, sealed } = await write(w);
    const repo = sealed.scopes[0]!.repositoryRef!;
    const item = { repo, kind: "issue" as const, id: "7" };
    expect(loadDelegation(w.sql, run.delegation!)!.granted.workItemRef).toEqual(item);
    const waiver = await waive(w, run.id, sealed.id);
    expect(waiver.scopeRefs).toEqual([repo]);
    expect(verifiedWaiver(waiverKey(SECRET), waiver as never)).toBe(true);
    const verdict = await append(w, verdictOf(w, run.id));
    expect([verdict.workItemRef, verdict.changeRef]).toEqual([item, { repo, id: "9" }]);
    expect(verdict.id).toBe(`vrd_${verdictContentHash(verdict)}`);
    const events = w.events().filter((e) => e.subject.work_item === APP);
    const kinds = ["delegation_granted", "run_claimed", "budget_reserved", "checkpoint_sealed"];
    for (const kind of [...kinds, "verdict_waiver_recorded", "verdict_recorded"])
      expect([kind, itemFromFields(events.find((e) => e.kind === kind)!.subject)]).toEqual([kind, item]);
    for (const event of events) expect(itemFromFields(event.subject)).toEqual(item);
    await whole(w);
    const { types } = await w.verify();
    for (const kind of ["events", "verdicts", "seals", "delegations", "waivers"])
      expect([kind, types[kind]!.failed, types[kind]!.withRefs! > 0]).toEqual([kind, 0, true]);
  });

  test("with no row nothing names a repository, and records are stored as they came", async () => {
    const w = world();
    w.github.fails = true;
    const { run, one, sealed } = await write(w);
    expect(sealed.scopes[0]).toEqual(one);
    expect("workItemRef" in loadDelegation(w.sql, run.delegation!)!.granted).toBe(false);
    expect("scopeRefs" in (await waive(w, run.id, sealed.id))).toBe(false);
    const given = verdictOf(w, run.id);
    expect(await append(w, given)).toEqual(given);
    for (const event of w.events()) expect(ITEM_KEYS.filter((key) => key in event.subject)).toEqual([]);
    await whole(w);
  });

  test("a reference a caller sends is never written", async () => {
    const w = world();
    w.github.fails = true;
    const { run } = await write(w);
    const repo = {
      repo: "repo_00000000-0000-4000-8000-000000000001" as never,
      binding: { provider: { kind: "github", instance: "github.com" }, id: "7" },
    };
    const given = verdictOf(w, run.id, { workItemRef: { repo, kind: "issue", id: "7" } });
    const stored = await append(w, given);
    expect("workItemRef" in stored).toBe(false);
    expect(stored.id).not.toBe(given.id);
  });

  test("a carry neither adds a reference nor changes one", async () => {
    const w = world();
    w.github.fails = true;
    const { run } = await write(w);
    const old = await append(w, verdictOf(w, run.id));
    createRepositoryTables(w.sql);
    w.sql.exec("INSERT INTO repository_runs VALUES (?, 'repo_x', 'acme/app', 1)", run.id);
    const receipt = { fromVerdict: old.id, oldHead: old.headSha, newHead: "n", oldBase: old.baseSha, newBase: "m" };
    const carried = verdictOf(w, run.id, { supersedes: old.id, carry: receipt, headSha: "n", baseSha: "m" });
    expect(await append(w, carried)).toEqual(carried);
  });

  test("a log that mixes records with and without references verifies and rebuilds", async () => {
    const w = world();
    w.github.fails = true;
    const { run } = await write(w);
    w.github.fails = false;
    const later = await w.start(undefined, "acme/app#8");
    expect((await append(w, verdictOf(w, run.id))).workItemRef).toBeUndefined();
    const second = verdictOf(w, later.id, { workItem: "acme/app#8" });
    expect((await append(w, second)).workItemRef?.id).toBe("8");
    const stamped = w.events().map((e) => "repo_id" in e.subject);
    expect([stamped.includes(true), stamped.includes(false)]).toEqual([true, true]);
    await whole(w);
    const { types, next } = await w.verify();
    expect([next, ...Object.values(types).map((tally) => tally.failed)]).toEqual([null, 0, 0, 0, 0, 0, 0]);
    expect([types.verdicts, types.delegations]).toMatchObject([
      { withRefs: 1, withoutRefs: 1 },
      { withRefs: 1, withoutRefs: 1 },
    ]);
  });

  test("a carry keeps the reference it repeats, whatever the row says by then", async () => {
    const w = world();
    const { run } = await write(w);
    const old = await append(w, verdictOf(w, run.id));
    expect(old.workItemRef).toBeDefined();
    w.sql.exec("DELETE FROM repository_runs");
    const receipt = { fromVerdict: old.id, oldHead: old.headSha, newHead: "n", oldBase: old.baseSha, newBase: "m" };
    const over = { supersedes: old.id, carry: receipt, headSha: "n", baseSha: "m" };
    const refs = { workItemRef: old.workItemRef, changeRef: old.changeRef };
    const carried = verdictOf(w, run.id, { ...over, ...refs });
    expect(await append(w, carried)).toEqual(carried);
  });

  test("a name the registry never recorded writes the records without a reference, and says why", async () => {
    const w = world();
    const { run } = await write(w);
    w.sql.exec("DELETE FROM repository_names");
    w.sql.exec("DELETE FROM repository_runs WHERE run_id != ?", run.id);
    w.sql.exec("UPDATE repository_runs SET asked_name = 'other/name'");
    const given = verdictOf(w, run.id);
    expect(await append(w, given)).toEqual(given);
    expect("scopeRefs" in (await waive(w, run.id, "seal_1"))).toBe(false);
    const last = w.events().at(-1)!;
    expect([last.kind, "repo_id" in last.subject]).toEqual(["verdict_waiver_recorded", false]);
    expect(w.warned.join("\n")).toContain("a verdict is written without its repository reference");
  });

  test("a waiver sent already signed with another repository is signed again without it", async () => {
    const w = world();
    const { run, sealed } = await write(w);
    const waiver = (await waive(w, run.id, sealed.id)) as never as Record<string, unknown>;
    const { signature: _old, ...unsigned } = waiver;
    const { signWaiver } = await import("@/core/seal/waiver.ts");
    const other = { ...sealed.scopes[0]!.repositoryRef!, repo: "repo_00000000-0000-4000-8000-000000000001" };
    const id = "waiver_00000000-0000-4000-8000-000000000009";
    const sent = signWaiver(waiverKey(SECRET), {
      ...unsigned,
      id,
      scopeRefs: [other],
      why: "because",
      whySalt: "s".repeat(32),
    } as never);
    const stored = (await w.call("/internal/waivers/", sent)).body as typeof waiver;
    expect("scopeRefs" in stored).toBe(false);
    expect(verifiedWaiver(waiverKey(SECRET), stored as never)).toBe(true);
  });

  test("a preview whose read failed still starts when the confirming read succeeds", async () => {
    const w = world();
    w.github.fails = true;
    const { termsHash } = await w.preview();
    w.github.fails = false;
    const run = await w.start(termsHash);
    expect(run.task).toBe(APP);
    expect("workItemRef" in loadDelegation(w.sql, run.delegation!)!.granted).toBe(false);
  });
});

describe("a sweep nobody asked for (#250)", () => {
  test("stops retrying a seal refused for good, until a person's recapture stores a seal", async () => {
    const w = world();
    const { one, made, sealed } = await write(w);
    const unsettled = async () =>
      ((await w.call(`/internal/seals/?unsettled=${"claude"}&from=0`)).body as { id: string }[]).length;
    w.sql.exec("UPDATE sessions SET detail = json_set(detail, '$.adapter', 'claude')");
    const missing = { ...one, status: "missing" as const };
    const again = made("seal_2", { scopes: [missing], supersedesSealId: sealed.id, capturedAt: Date.now() + 1 });
    await w.call("/internal/seals/?force", again);
    expect(await unsettled()).toBe(1);
    const other = { ...sealed.scopes[0]!.repositoryRef!, repo: "repo_00000000-0000-4000-8000-000000000001" };
    const moved = { ...missing, repositoryRef: other };
    const refused = await w.call(
      "/internal/seals/",
      made("seal_3", { scopes: [moved as never], capturedAt: Date.now() + 2 }),
    );
    expect(refused.status).toBe(409);
    expect(await unsettled()).toBe(0);
    await w.call("/internal/seals/?force", made("seal_4", { scopes: [missing], capturedAt: Date.now() + 3 }));
    expect(await unsettled()).toBe(1);
  });
});
