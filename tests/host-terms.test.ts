import { readFileSync } from "node:fs";
import { afterEach, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import type { DurableObjectState } from "@cloudflare/workers-types";
import type { Fetch } from "@/core/fetch.ts";
import { readFactory } from "@/github/factory-read.ts";
import { hostedBoard, repositoryReader } from "@/hosted/board.ts";
import { cloudActions } from "@/hosted/start-actions.ts";
import { hostTerms } from "@/hosted/host-terms.ts";
import type { PresenceClient } from "@/presence/client.ts";
import { PAGE } from "@/web/assets.ts";
import { boardPage } from "./fixtures/board-page.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { offerPage } from "./fixtures/start-card.ts";

const offered = {
  labels: { bits: "supervised" },
  terms: {
    expiresAt: { value: Date.now() + 3_600_000 },
    budgetCeilingCents: { value: 500 },
    maxWriteRuns: { value: 3 },
    model: { value: { chosen: "m" } },
    bits: { value: {} },
  },
};
const HOST = { id: "h1", login: "ada", machine: "box", harnesses: ["claude-code", "codex"], runs: ["claude-code"] };
const ASK = { runner: "h1", task: "acme/app#1", harness: "claude-code" };
afterEach(() => {
  mock.restore();
  setSystemTime();
});

let orgs = 0;

/** world is a hosted board's host terms and Start over a real PresenceObject, and a repository with a factory. */
function world(switchedOn = true, cloud?: object, runs = HOST.runs) {
  spyOn(console, "warn").mockImplementation(() => {});
  const repo = { factory: "F1", version: "0.2.0", broken: false, own: "" };
  const calls: string[] = [];
  const files: Record<string, string> = {
    "/contents/workers/boss/worker.md": "---\nworkerRole: foreman\n---\nRoute.\n",
    "/contents/workers/coder/worker.md": "---\nworkerRole: implement\nmodel: claude-opus-5-5\n---\nWrite.\n",
  };
  files["/contents/workers/second/worker.md"] = files["/contents/workers/coder/worker.md"]!;
  const yaml = () =>
    repo.own ||
    `schemaVersion: "${repo.version}"\nname: ${repo.factory}\nrepositories:\n  - {owner: acme, name: app}\n` +
      "workerDefaults:\n  model: claude-sonnet-5-5\n";
  const fetcher = (async (url: string) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === "/user") return Response.json({ login: "ada", id: 42 });
    if (path.includes("/memberships/")) return Response.json({ state: "active", role: "member" });
    if (!path.startsWith("/repos/acme/app")) return new Response("sources:\n  - project: 1\n");
    const rest = path.slice("/repos/acme/app".length);
    if (rest === "") return Response.json({ id: 101, full_name: "acme/app", default_branch: "main" });
    if (rest === "/contents/factory.yaml" && !new URL(url).search) return Response.json({});
    if (rest === "/commits/heads/main")
      return Response.json({ sha: (repo.factory === "F2" ? "b" : "a").repeat(40), commit: { tree: { sha: "t" } } });
    if (rest === "/git/trees/t") {
      const paths = ["factory.yaml", ...Object.keys(files).map((file) => file.slice("/contents/".length))];
      return Response.json({ truncated: false, tree: paths.map((p) => ({ path: p, type: "blob", size: 80 })) });
    }
    if (repo.broken && rest.endsWith("coder/worker.md")) return new Response("", { status: 500 });
    return new Response(rest === "/contents/factory.yaml" ? yaml() : files[rest]);
  }) as Fetch;
  spyOn(globalThis, "fetch").mockImplementation(fetcher as typeof fetch);
  const sql = memorySql();
  const values = new Map<string, unknown>();
  const kv = { get: (k: string) => values.get(k), put: (k: string, v: unknown) => void values.set(k, v) };
  const storage = { sql, transactionSync: sql.transactionSync, kv, setAlarm() {}, deleteAlarm() {} };
  const state = { storage, getWebSockets: () => [], acceptWebSocket() {} } as unknown as DurableObjectState;
  const presence = {
    runners: async () => [{ ...HOST, runs, roles: true }],
    put: async (input: unknown) => input,
    release: async () => {},
  } as unknown as PresenceClient;
  const read = repositoryReader("gh", fetcher);
  const actions = cloudActions(
    {
      org: `host-terms-${++orgs}`,
      session: { login: "ada", userId: 42, csrf: "c", accessToken: `gh-terms${orgs}` },
      presence: new PresenceObject(state, { SESSION_SECRET: "ef".repeat(32) }),
      fetch: fetcher,
      factory: switchedOn,
      held: true,
      cloud,
      readFactory: (name: string) => readFactory(name, "gh", fetcher),
      readRepositoryId: read,
    } as unknown as Parameters<typeof cloudActions>[0],
    presence,
  );
  const has = (table: string) => sql.exec(`SELECT 1 FROM sqlite_master WHERE name = '${table}'`).toArray().length > 0;
  const where = (table: string) => (table === "delegations" ? " WHERE id != 'dlg_seeded'" : "");
  const count = (table: string) =>
    has(table) ? sql.exec(`SELECT * FROM ${table}${where(table)}`).toArray().length : 0;
  const granted = () =>
    sql.exec("SELECT detail FROM delegations WHERE id != 'dlg_seeded'").toArray()[0]!.detail as string;
  return { actions, repo, calls, count, granted };
}

test("a host Start shows the factory, definition, model, expiry and runs, and grants nothing", async () => {
  const w = world();
  const shown = await w.actions.terms!(ASK);
  expect(shown.terms?.factory).toMatchObject({ name: "F1", specVersion: "0.2.0" });
  expect(shown.terms?.definitionHash).toMatch(/^[0-9a-f]{64}$/);
  expect(shown.terms?.model.value.chosen).toBe("claude-sonnet-5-5");
  expect(shown.terms?.maxWriteRuns.value).toBeGreaterThan(0);
  expect((await w.actions.terms!({ ...ASK, role: "coder" })).terms?.model.value.chosen).toBe("claude-opus-5-5");
  expect([w.count("delegations"), w.count("sessions")]).toEqual([0, 0]);
});

test("the terms of a headless Codex run name the model its Start grants", async () => {
  const w = world(false, undefined, ["codex"]);
  const codex = { ...ASK, harness: "codex" };
  const { terms, termsHash } = await w.actions.terms!(codex);
  expect(terms?.model.value.chosen).toBe("gpt-6-luna");
  // No host socket is open, so the Start fails when it sends the run, after its grant.
  await expect(w.actions.start({ ...codex, termsHash: termsHash! })).rejects.toThrow();
  expect(JSON.parse(w.granted()).granted.model.value.chosen).toBe("gpt-6-luna");
});

test("with the factory off, the terms still carry the definition hash", async () => {
  const shown = await world(false).actions.terms!(ASK);
  expect(shown.terms?.definitionHash).toMatch(/^[0-9a-f]{64}$/);
  expect(shown.terms?.factory).toBeUndefined();
});

test("a host or role that can't start says why, and records nothing", async () => {
  const w = world();
  expect((await w.actions.terms!({ ...ASK, harness: "codex" })).fix).toContain("no terms");
  expect((await w.actions.terms!({ ...ASK, role: "nobody" })).fix).toContain("declares no role nobody");
  expect((await w.actions.terms!({ ...ASK, role: "boss" })).fix).toContain("foreman");
  // A refused factory is recorded when a Start is refused, never for a look.
  const broken = world();
  broken.repo.factory = "[";
  const { fix } = await broken.actions.terms!({ ...ASK, role: "coder" });
  expect(fix).toStartWith("the repository's factory is refused: ");
  expect(broken.count("events")).toBe(0);
});

test("a host Start grants only the terms shown, and a factory that changed gives new terms", async () => {
  const w = world();
  await expect(w.actions.start(ASK)).rejects.toThrow("read the terms first");
  const { termsHash } = await w.actions.terms!(ASK);
  w.repo.factory = "F2";
  // Past the time a factory read is reused for.
  setSystemTime(new Date(Date.now() + 61_000));
  expect(await w.actions.start({ ...ASK, termsHash: termsHash! })).toMatchObject({
    changed: ["terms"],
    terms: { factory: { name: "F2" } },
  });
  expect([w.count("delegations"), w.count("sessions")]).toEqual([0, 0]);
  const next = await w.actions.terms!(ASK);
  // No host socket is open, so the Start fails when it sends the run, after its grant.
  await expect(w.actions.start({ ...ASK, termsHash: next.termsHash! })).rejects.toThrow();
  expect(w.count("sessions")).toBe(1);
});

test("wboard's own factory file shows terms, and the Start grants the definition shown", async () => {
  const w = world();
  // The repository's own file, pointed at this test's repository.
  w.repo.own = readFileSync("factory.yaml", "utf8")
    .replaceAll("wazootech", "acme")
    .replace("name: wboard\r\n    id", "name: app\r\n    id")
    .replace("name: wboard\n    id", "name: app\n    id")
    .replace('"1488826987"', '"101"');
  expect(w.repo.own).toContain("0.2.0+wboard.1");
  const shown = await w.actions.terms!(ASK);
  expect(shown.terms?.factory).toMatchObject({ name: "wboard", specVersion: "0.2.0+wboard.1" });
  // A second look reuses the repository read, and still knows the repository's ID and reference.
  const again = await w.actions.terms!({ ...ASK, task: "acme/app#2" });
  expect(again.terms?.definitionHash).toBe(shown.terms!.definitionHash);
  expect(again.terms?.workItemRef).toBeDefined();
  // Later cards read the repository from GitHub no further.
  const repository = () => w.calls.filter((path) => path === "/repos/acme/app").length;
  const read = repository();
  await w.actions.terms!({ ...ASK, task: "acme/app#3" });
  expect(repository()).toBe(read);
  // No host socket is open, so the Start fails when it sends the run, after its grant.
  await expect(w.actions.start({ ...ASK, termsHash: shown.termsHash! })).rejects.not.toThrow("factory");
  expect(JSON.parse(w.granted()).granted.definitionHash).toBe(shown.terms!.definitionHash);
});

test("a factory that fails to read is not read once per card, and a Start still reads it", async () => {
  const w = world();
  w.repo.broken = true;
  const look = (n: number) => w.actions.terms!({ ...ASK, task: `acme/app#${n}` });
  const reads = () => w.calls.filter((path) => path.endsWith("coder/worker.md")).length;
  for (let card = 1; card <= 40; card++) expect((await look(card)).fix).toContain("could not read the factory");
  expect(reads()).toBe(1);
  await expect(w.actions.start({ ...ASK, termsHash: "x" })).rejects.toThrow();
  expect(reads()).toBe(2);
  w.repo.broken = false;
  setSystemTime(new Date(Date.now() + 31_000));
  expect((await look(1)).termsHash).toBeDefined();
});

test("terms shown for one role start no other, though the model is the same", async () => {
  const w = world();
  const coder = (await w.actions.terms!({ ...ASK, role: "coder" })).termsHash!;
  const none = (await w.actions.terms!(ASK)).termsHash!;
  for (const [role, termsHash] of [
    ["second", coder],
    [undefined, coder],
    ["coder", none],
  ])
    await expect(w.actions.start({ ...ASK, role, termsHash: termsHash! })).rejects.toThrow("another role");
  expect([w.count("delegations"), w.count("sessions")]).toEqual([0, 0]);
  await expect(w.actions.start({ ...ASK, role: "coder", termsHash: coder })).rejects.not.toThrow("another role");
  expect(w.count("sessions")).toBe(1);
});

test("new terms answered to a role's click are that role's too", async () => {
  const w = world();
  const { termsHash } = await w.actions.terms!({ ...ASK, role: "coder" });
  w.repo.factory = "F2";
  setSystemTime(new Date(Date.now() + 61_000));
  const changed = await w.actions.start({ ...ASK, role: "coder", termsHash: termsHash! });
  expect(changed).toMatchObject({ changed: ["terms"] });
  const next = w.actions.start({ ...ASK, role: "coder", termsHash: (changed as { termsHash: string }).termsHash });
  await expect(next).rejects.not.toThrow("another role");
  expect(w.count("sessions")).toBe(1);
});

test("terms that replace a delegation say what they end", async () => {
  const w = world();
  const { termsHash } = await w.actions.terms!(ASK);
  await expect(w.actions.start({ ...ASK, termsHash: termsHash! })).rejects.toThrow();
  const id = JSON.parse(w.granted()).id as string;
  const next = await w.actions.terms!({ ...ASK, supersedes: id });
  expect(next.ends).toEqual([{ delegation: id, workItem: ASK.task }]);
});

test("the factory is read at the commit the role was picked from", async () => {
  const asked: unknown[] = [];
  const role = async () => ({ name: "coder", sha: "c".repeat(40), promptHash: "p", model: "m" });
  const deps = {
    session: { login: "ada", userId: 42 },
    adapter: { id: "host" },
    now: () => 0,
    presence: { runners: async () => [{ ...HOST, roles: true }] },
    internal: { start: async () => ({ kind: "refused", reason: "no" }) },
    role,
    stamp: async (_task: string, commit?: string) => void asked.push(commit),
  };
  await hostTerms(deps as unknown as Parameters<typeof hostTerms>[0], { ...ASK, role: "coder" });
  expect(asked).toEqual(["c".repeat(40)]);
});

/** card is a host card whose role list and terms a fake server answers; it records what the page sends. */
async function card(terms: (role: string) => object) {
  const looked: string[] = [];
  const started: Record<string, unknown>[] = [];
  const page = await offerPage(async (url, body) => {
    const query = new URL(url, "https://board").searchParams;
    if (url.startsWith("api/roles")) return Response.json({ roles: ["coder"] });
    if (body) return (started.push(body), Response.json({ ok: true }));
    looked.push(query.get("role") ?? "");
    return Response.json(terms(query.get("role") ?? ""));
  });
  return { page, looked, started };
}

test("a host card sends only the hash of the terms shown for its picked role", async () => {
  const shown = (role: string) => ({ ...offered, termsHash: `hash-${role || "none"}` });
  const { page, looked, started } = await card(shown);
  await page.pick(page.host, "m1|claude-code");
  await page.pick(page.role, "coder");
  expect(looked).toEqual(["", "coder"]);
  await page.click();
  expect(started).toMatchObject([{ role: "coder", termsHash: "hash-coder" }]);
});

test("a host card with no terms sends no Start", async () => {
  const { page, started } = await card(() => ({ fix: "no" }));
  await page.pick(page.host, "m1|claude-code");
  await page.click();
  expect(started).toEqual([]);
});

test("a host card's line is its subscription and what will be granted, in the cloud's words", () => {
  const source = /\/\/ startTermsStart\n([\s\S]*?)\/\/ startTermsEnd/.exec(PAGE.replaceAll("\r\n", "\n"))![1];
  const hostLine = new Function(`${source}; return hostLine;`)() as (s: object, role: string, now: number) => string;
  const terms = {
    expiresAt: { value: 86_400_000 },
    maxWriteRuns: { value: 3 },
    model: { value: { chosen: "claude-opus-5-5" } },
    factory: { name: "wboard", specVersion: "0.2.0", ignored: [] },
    definitionHash: "d6fa5d0000",
    budgetCeilingCents: { value: 500 },
  };
  expect(hostLine({ terms, labels: { bits: "supervised" } }, "coder", 0)).toBe(
    "Runs headless on your own subscription: a self-delegation at $0, recorded · role coder · " +
      "model claude-opus-5-5 · no spending limit is enforced · expires in 24h · 3 write runs · " +
      "supervised · factory wboard (spec 0.2.0) · definition d6fa5d…",
  );
  expect(hostLine({ fix: "no" }, "", 0)).toBe("Cannot start: no");
});

test("only host cards in view look up their terms", async () => {
  const page = boardPage(async () => Response.json({ roles: [] }), 2, 15_000, "m1|claude-code");
  page.draw([1, 2, 3, 4, 5, 6].map((n) => `acme/app#${n}`));
  await page.settle();
  expect(page.asked.filter((url) => url === "api/start-terms")).toHaveLength(2);
});

test("the hosted board holds a host Start to the terms its card showed", async () => {
  const presence = { fetch: async () => Response.json([HOST]) };
  const session = { login: "ada", userId: 42, csrf: "c", accessToken: "gh-board" };
  const fetch = async () => new Response("sources:\n  - project: 1\n");
  const deps = { org: "host-terms-board", session, presence, board: presence, fetch };
  const { actions } = hostedBoard(deps as unknown as Parameters<typeof hostedBoard>[0]);
  await expect(actions!.start(ASK)).rejects.toThrow("read the terms first");
});

test("role lists, a role's terms and cloud terms reuse a failed factory read too", async () => {
  const cloud = { adapter: { id: "managed" }, models: async () => ({ models: [{ id: "m" }] }) };
  const asks = [
    (w: ReturnType<typeof world>) => w.actions.roles!(ASK.task),
    (w: ReturnType<typeof world>) => w.actions.terms!({ ...ASK, role: "coder" }),
    (w: ReturnType<typeof world>) => w.actions.terms!({ runner: "cloud", task: ASK.task, harness: "m" }),
  ];
  for (const ask of asks) {
    const w = world(true, cloud);
    w.repo.broken = true;
    await ask(w).catch(() => {});
    await ask(w).catch(() => {});
    expect(w.calls.filter((path) => path.endsWith("coder/worker.md"))).toHaveLength(1);
  }
});

test("a host look says why the delegation would refuse it", async () => {
  const deps = {
    session: { login: "ada", userId: 42 },
    adapter: { id: "host" },
    now: () => 0,
    presence: { runners: async () => [HOST] },
    internal: { start: async () => ({ kind: "refused", reason: "the delegation is spent" }) },
  };
  const shown = await hostTerms(deps as unknown as Parameters<typeof hostTerms>[0], ASK);
  expect(shown).toEqual({ fix: "the delegation is spent" });
});
