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
import { hostWorld } from "./fixtures/host-world.ts";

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

test("the list leaves out the foreman, and is empty without a factory", async () => {
  expect(await roleLister(async () => found())(TASK)).toEqual(["coder"]);
  expect(await roleLister(async () => ({ found: false }))(TASK)).toEqual([]);
  expect(await roleLister(async () => Promise.reject(new Error("503")))(TASK)).toEqual([]);
});

test("the API refuses a role that is not a worker name, and passes a good one on", async () => {
  const seen: unknown[] = [];
  const actions = {
    token: "t",
    runners: async () => [],
    start: async (request: unknown) => void seen.push(request),
    message: async () => {},
    roles: async () => ["coder"],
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
  expect(await listed?.json()).toEqual(["coder"]);
});

test("the cloud's refusal says roles run on a host", () => {
  expect(CLOUD_ROLE_REFUSAL).toContain("host");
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
    runners: async () => [{ id: "m1", machine: "box", runs: ["claude-code"] }],
  } as unknown as typeof w.starts.presence;
  const role = roleResolver(async () => found(`${BASE}hooks: []\n`), allow);
  const deps = { ...w.starts, internal, presence, role } as typeof w.starts;
  const request = { runner: "m1", task: TASK, harness: "claude-code", role: "coder" };
  await expect(startOnHost(deps, request, async () => {})).rejects.toBeInstanceOf(FactoryRefused);
  expect(events).toHaveLength(1);
  expect(w.records()).toHaveLength(0);
});

test("a role's fixer inherits its role and instructions", () => {
  const ref = { name: "coder", sha: SHA, promptHash: "h" };
  expect(carriedRole({ factoryRole: ref } as RunRecord)).toEqual({
    record: { factoryRole: ref },
    spec: { instructions: { role: "coder", commit: SHA, hash: "h" } },
  });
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
