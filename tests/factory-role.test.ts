import { expect, test } from "bun:test";
import type { FactoryRead } from "@/github/factory-read.ts";
import { CLOUD_ROLE_REFUSAL, roleLister, roleResolver } from "@/hosted/factory-role.ts";
import { FactoryRefused } from "@/hosted/factory-stamp.ts";
import { parseFactory } from "@/factory/factory-file.ts";
import type { StartSpec } from "@/backend/contract.ts";
import { carriedRole } from "@/backend/review-policy/role-carry.ts";
import type { RunRecord } from "@/core/run.ts";
import { hostStart, startOnHost } from "@/hosted/host-start.ts";
import { handleAction } from "@/web/actions.ts";
import { CLOUD_RUNNER } from "@/hosted/cloud-start.ts";
import { cloudStartWithTerms, cloudTerms } from "@/hosted/cloud-terms.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { hostWorld } from "./fixtures/host-world.ts";
import { reviewed } from "./fixtures/review-acting.ts";
import { startWorld } from "./fixtures/start-world.ts";

const MODEL = "claude-sonnet-5-5";

const PLACE = { login: "ada", machine: "box", harness: "claude-code" };

const TASK = "acme/app#7";
const SHA = "a".repeat(40);
const BASE = `schemaVersion: "0.2.0"
name: Acme
repositories:
  - owner: acme
    name: app
workerDefaults:
  model: claude-sonnet-5-5
`;
const found = (factory = BASE): FactoryRead => ({
  found: true,
  sha: SHA,
  files: {
    factory,
    workers: {
      boss: "---\nworkerRole: foreman\n---\nRoute.\n",
      coder: "---\nmodel: claude-opus-5-5\n---\nWrite code.\n",
    },
    directories: [],
    workerDirectories: {},
  },
  sources: [["factory.yaml", "b".repeat(64)]],
});
const allow = async () => [] as string[];

test("a role resolves to its own model, name, commit and prompt hash", async () => {
  const pick = await roleResolver(async () => found(), allow)(TASK, "coder");
  const read = found();
  const parsed = parseFactory(
    read.found ? read.files : { factory: "", workers: {}, directories: [], workerDirectories: {} },
    "acme/app",
  );
  const hash = parsed.ok ? parsed.factory.roles.find((r) => r.name === "coder")?.promptHash : "";
  expect(pick).toEqual({ name: "coder", sha: SHA, promptHash: hash ?? "", model: "claude-opus-5-5" });
});

test("a foreman, an undeclared role, no factory and a model outside the allowlist refuse", async () => {
  const resolve = roleResolver(async () => found(), allow);
  await expect(resolve(TASK, "boss")).rejects.toThrow("foreman");
  await expect(resolve(TASK, "ghost")).rejects.toThrow("declares no role");
  await expect(roleResolver(async () => ({ found: false }), allow)(TASK, "coder")).rejects.toThrow("no factory");
  await expect(
    roleResolver(
      async () => found(),
      async () => ["claude-sonnet-5-5"],
    )(TASK, "coder"),
  ).rejects.toThrow("models.allow");
  await expect(roleResolver(async () => found(`${BASE}hooks: []\n`), allow)(TASK, "coder")).rejects.toBeInstanceOf(
    FactoryRefused,
  );
});

test("the list leaves out the foreman, is empty without a factory, and reports a reason when the factory is unknown", async () => {
  expect(await roleLister(async () => found())(TASK)).toEqual({ roles: ["coder"] });
  expect(await roleLister(async () => ({ found: false }))(TASK)).toEqual({ roles: [] });
  expect(await roleLister(async () => Promise.reject(new Error("503")))(TASK)).toEqual({
    roles: [],
    reason: "Could not read this factory's roles.",
  });
  const refused = await roleLister(async () => found("name: Acme"))(TASK);
  expect(refused.roles).toEqual([]);
  expect(refused.reason).toStartWith("The factory is refused: ");
  expect(refused.reason).not.toContain("acme/app");
});

test("the API refuses a role that is not a worker name, and passes a good one on", async () => {
  const seen: unknown[] = [];
  const actions = {
    token: "t",
    runners: async () => [],
    start: async (request: unknown) => void seen.push(request),
    message: async () => {},
    roles: async () => ({ roles: ["coder"] }),
  };
  const post = (role: unknown) =>
    handleAction(
      new Request("http://x/api/start", {
        method: "POST",
        headers: { origin: "http://x", "content-type": "application/json", "x-wboard-token": "t" },
        body: JSON.stringify({ runner: "m1", task: TASK, harness: "claude", role }),
      }),
      actions,
    );
  expect((await post("../x"))?.status).toBe(400);
  expect((await post("coder"))?.status).toBe(202);
  expect(seen).toMatchObject([{ role: "coder" }]);
  const listed = await handleAction(new Request(`http://x/api/roles?task=${encodeURIComponent(TASK)}`), actions);
  expect(await listed?.json()).toEqual({ roles: ["coder"] });
  // A failed read is not an empty list: the page would drop a picked role that still exists.
  const failing = { ...actions, roles: async () => Promise.reject(new Error("503")) };
  const failed = await handleAction(new Request(`http://x/api/roles?task=${encodeURIComponent(TASK)}`), failing);
  expect(failed?.status).toBe(502);
  expect(await failed?.json()).toEqual({ error: "Could not read this factory's roles.", roles: [] });
});

test("a cloud Start with a role is refused, and reserves nothing", async () => {
  const w = startWorld();
  const terms = await cloudTerms(w.deps, undefined, {
    runner: CLOUD_RUNNER,
    task: TASK,
    harness: MODEL,
    role: "coder",
  });
  expect(terms).toEqual({ fix: CLOUD_ROLE_REFUSAL });
  const request = { runner: CLOUD_RUNNER, task: TASK, harness: MODEL, role: "coder" };
  await expect(cloudStartWithTerms(w.deps, undefined, request)).rejects.toThrow("host");
  expect(w.delegations.forTask(TASK)).toEqual([]);
});

test("a role Start needs a host that announces role support, on a claude harness", async () => {
  const w = hostWorld(() => "x");
  const runner = { id: "m1", machine: "box", runs: ["claude-code", "codex"] };
  const withHost = (info: object) =>
    ({
      ...w.starts,
      presence: { ...w.starts.presence, runners: async () => [{ ...runner, ...info }] },
      role: roleResolver(async () => found(), allow),
    }) as unknown as typeof w.starts;
  const ask = (harness: string, info: object) =>
    startOnHost(withHost(info), { runner: "m1", task: TASK, harness, role: "coder" }, async () => {});
  await expect(ask("claude-code", {})).rejects.toThrow("too old");
  await expect(ask("codex", { roles: true })).rejects.toThrow("claude-code harness");
  expect(w.records()).toHaveLength(0);
});

test("two roles on one model in one minute are two intents", async () => {
  const w = hostWorld(() => "x");
  const coder = await roleResolver(async () => found(), allow)(TASK, "coder");
  await hostStart(w.starts, PLACE, TASK, undefined, undefined, coder);
  await w.settle();
  // The first run failed fast, as a missing factory commit on the host does.
  w.store.update(w.records()[0]!.id, { move: { state: "failed", endedBy: "adapter", reason: "no commit" } });
  // Only the reservation matters here: the fake host link refuses this second run's message.
  const other = { ...coder, name: "other", promptHash: "z" };
  await hostStart(w.starts, PLACE, TASK, undefined, undefined, other).catch(() => {});
  await w.settle();
  expect(new Set(w.records().map((record) => record.intentKey)).size).toBe(2);
});

test("a host Start as a role runs on the role's model and records the role and its instructions", async () => {
  const w = hostWorld(() => "Opened it.");
  const specs: StartSpec[] = [];
  const adapter = { ...w.starts.adapter, start: (spec: StartSpec) => (specs.push(spec), w.starts.adapter.start(spec)) };
  const pick = await roleResolver(async () => found(), allow)(TASK, "coder");
  await hostStart({ ...w.starts, adapter }, PLACE, TASK, undefined, undefined, pick);
  await w.settle();
  expect(w.records()[0]).toMatchObject({
    model: "claude-opus-5-5",
    factoryRole: { name: "coder", sha: SHA, promptHash: pick.promptHash },
  });
  expect(specs[0]).toMatchObject({
    model: "claude-opus-5-5",
    instructions: { role: "coder", commit: SHA, hash: pick.promptHash },
  });
});

test("a refused factory with a role is recorded once and starts no run", async () => {
  const w = hostWorld(() => "x");
  const events: unknown[] = [];
  const internal = { ...w.starts.internal, factoryRefused: async (r: unknown) => void events.push(r) };
  const presence = {
    ...w.starts.presence,
    runners: async () => [{ id: "m1", machine: "box", runs: ["claude-code"], roles: true }],
  } as unknown as typeof w.starts.presence;
  const role = roleResolver(async () => found(`${BASE}hooks: []\n`), allow);
  const deps = { ...w.starts, internal, presence, role } as typeof w.starts;
  const request = { runner: "m1", task: TASK, harness: "claude-code", role: "coder" };
  await expect(startOnHost(deps, request, async () => {})).rejects.toBeInstanceOf(FactoryRefused);
  expect(events).toHaveLength(1);
  expect(w.records()).toHaveLength(0);
});

test("a role's fixer carries the role and instructions, and the reviewer neither", async () => {
  const ref = { name: "coder", sha: SHA, promptHash: "h" };
  const r = await reviewed({}, undefined, undefined, { factoryRole: ref });
  r.say("fake_2", "iterate", "x must be 2");
  await Promise.all([syncOrg(r.deps), syncOrg(r.deps)]);
  await syncOrg(r.deps);
  const [fixer] = r.fixers();
  expect(fixer).toMatchObject({ factoryRole: ref });
  expect(r.adapter.sessions.get(fixer!.nativeId)!.spec.instructions).toEqual({ role: "coder", commit: SHA, hash: "h" });
  const [reviewer] = r.reviewers();
  expect(reviewer!.factoryRole).toBeUndefined();
  expect(r.adapter.sessions.get(reviewer!.nativeId)!.spec.instructions).toBeUndefined();
  expect(carriedRole({} as RunRecord)).toEqual({ record: {}, spec: {} });
});

test("a role on a host that cannot run headless is refused, and the foreman never starts", async () => {
  const w = hostWorld(() => "x");
  const plain = async () => {
    throw new Error("opened by hand");
  };
  const request = { runner: "nobody", task: TASK, harness: "claude-code", role: "coder" };
  await expect(startOnHost(w.starts, request, plain)).rejects.toThrow("cannot run a role");
  const deps = { ...w.starts, role: roleResolver(async () => found(), allow) };
  await expect(deps.role(TASK, "boss")).rejects.toThrow("foreman");
});
