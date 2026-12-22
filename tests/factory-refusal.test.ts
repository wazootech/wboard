import { expect, test } from "bun:test";
import { IMPLICIT_POLICY } from "@/backend/org-policy.ts";
import { parseConfig } from "@/config/parse.ts";
import { sourceOf } from "@/core/definition/build.ts";
import type { FactoryRead } from "@/github/factory-read.ts";
import { currentStamp } from "@/hosted/definition-stamp.ts";
import { roleResolver } from "@/hosted/factory-role.ts";
import { FactoryRefused } from "@/hosted/factory-stamp.ts";
import { withStamp } from "@/hosted/start-reserve.ts";
import { EventLog } from "@/worker/event-log.ts";
import { FACTORY_REFUSAL_PATH, handleFactoryRefusal, type FactoryRefusalRecord } from "@/worker/factory-refusal.ts";
import type { Internal } from "@/worker/internal.ts";
import { NOW } from "./fixtures/event-draft.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const TASK = "acme/app#7";
const SECRET = "sk-a-file-value-that-must-not-leak";
const BASE = `schemaVersion: "0.2.0"
name: Acme
repositories:
  - owner: acme
    name: app
workerDefaults:
  model: claude-sonnet-5-5
`;
const read = (factory: string) => async (): Promise<FactoryRead> => ({
  found: true,
  sha: "a".repeat(40),
  files: {
    factory,
    workers: { boss: "---\nworkerRole: foreman\n---\nRoute.\n" },
    directories: [],
    workerDirectories: {},
  },
  sources: [["factory.yaml", "b".repeat(64)]],
});

const log = () =>
  new EventLog(
    memorySql(),
    () => "acme",
    () => NOW,
  );
const stampOf = (factory: string, allow?: string[]) => (task?: string) =>
  currentStamp(
    {
      read: async () => ({
        config: parseConfig({ org: "acme", sources: [{ project: 1 }], ...(allow && { models: { allow } }) }),
        sourceHash: sourceOf(".github/wboard.yml", new TextEncoder().encode("a: 1")),
      }),
      payer: async () => IMPLICIT_POLICY,
      factory: read(factory),
    },
    task ?? TASK,
  );

/** start runs the Start's stamp step, and writes what the Worker's route would write into `events`. */
async function start(factory: string, events: EventLog, delegation?: string): Promise<unknown> {
  const internal = {
    factoryRefused: async (record: FactoryRefusalRecord) => {
      const request = new Request(`https://x${FACTORY_REFUSAL_PATH}`, { method: "POST", body: JSON.stringify(record) });
      expect((await handleFactoryRefusal(request, events)).status).toBe(200);
    },
  } as Internal;
  return withStamp({}, stampOf(factory), delegation, TASK, internal).catch((error: unknown) => error);
}

test("a refused Start leaves one event naming the refused and ignored sections, and no file value", async () => {
  const events = log();
  const refused = await start(`${BASE}hooks: []\nsecrets: [${SECRET}]\nx-foo: ${SECRET}\n`, events);
  expect(refused).toBeInstanceOf(FactoryRefused);
  const [only, ...rest] = events.range(0, 100);
  expect(rest).toEqual([]);
  expect(only?.kind).toBe("decision_recorded");
  expect(only?.subject.work_item).toBe(TASK);
  expect(only?.detail).toMatchObject({
    decision: "factory_refused",
    repository: "acme/app",
    commit: "a".repeat(40),
    ignored: "x-foo",
    ignored_count: 1,
  });
  expect(String(only?.detail.refused).split(",")).toEqual(expect.arrayContaining(["hooks", "secrets"]));
  expect(JSON.stringify(events.range(0, 100))).not.toContain(SECRET);
});

test("each refusal leaves its own event, and an accepted Start or one under a delegation leaves none", async () => {
  const events = log();
  await start(`${BASE}hooks: []\n`, events);
  await start(`${BASE}hooks: []\n`, events);
  expect(events.range(0, 100)).toHaveLength(2);
  const accepted = await start(BASE, events);
  expect(accepted).toHaveProperty("definition");
  await start(`${BASE}hooks: []\n`, events, "dlg_open");
  expect(events.range(0, 100)).toHaveLength(2);
});

test("the route refuses a record that is not names and a commit", async () => {
  const post = (body: unknown) =>
    handleFactoryRefusal(
      new Request(`https://x${FACTORY_REFUSAL_PATH}`, { method: "POST", body: JSON.stringify(body) }),
      log(),
    );
  const good = { task: TASK, repo: "acme/app", sha: "a".repeat(40), refused: ["hooks"], ignored: [] };
  expect((await post(good)).status).toBe(200);
  expect((await post({ ...good, refused: "hooks" })).status).toBe(400);
  expect((await post({ ...good, sha: "main" })).status).toBe(400);
});

test("an unsafe or empty name is made safe and the event is still written", async () => {
  const events = log();
  const long = `${"w".repeat(64)}: undeclared`;
  const record = {
    task: TASK,
    repo: "acme/app",
    sha: "a".repeat(40),
    refused: ["", `a b ${SECRET}`, long],
    ignored: [""],
  };
  const request = new Request(`https://x${FACTORY_REFUSAL_PATH}`, { method: "POST", body: JSON.stringify(record) });
  expect((await handleFactoryRefusal(request, events)).status).toBe(200);
  const [only] = events.range(0, 100);
  const names = String(only?.detail.refused).split(",");
  expect(names[0]).toBe("?");
  expect(names.every((n) => n.length <= 80 && /^[A-Za-z0-9_.:/?-]+$/.test(n))).toBe(true);
  expect(only?.detail.ignored).toBe("?");
});

test("refused_count carries the real total when the list was cut", async () => {
  const events = log();
  const keys = Array.from({ length: 30 }, (_, i) => `k${i}: 1`).join("\n");
  await start(`${BASE}${keys}\n`, events);
  expect(events.range(0, 100)[0]?.detail.refused_count).toBe(30);
});

test("FactoryRefused carries the refused and ignored totals as numbers, past the cut lists", async () => {
  const events = log();
  const keys = Array.from({ length: 30 }, (_, i) => `k${i}: 1`).join("\n");
  const ignored = Array.from({ length: 25 }, (_, i) => `x-k${i}: 1`).join("\n");
  const refused = await start(`${BASE}${keys}\n${ignored}\n`, events);
  expect(refused).toBeInstanceOf(FactoryRefused);
  expect((refused as FactoryRefused).total).toEqual({ refused: 30, ignored: 25 });
  expect((refused as FactoryRefused).ignored).toHaveLength(20);
  expect(events.range(0, 100)[0]?.detail).toMatchObject({ refused_count: 30, ignored_count: 25 });
});

test("a model refused by the allowlist keeps the real ignored total, at Start and for a role", async () => {
  const ignored = Array.from({ length: 25 }, (_, i) => `x-k${i}: 1`).join("\n");
  const factory = `${BASE}${ignored}\n`;
  const allow = ["claude-opus-5-5"];
  const worker = read(factory);
  const withRole = async (): Promise<FactoryRead> => {
    const found = await worker();
    if (!found.found) throw new Error("unreachable");
    const workers = { ...found.files.workers, dev: "---\nworkerRole: implement\n---\nWrite.\n" };
    return { ...found, files: { ...found.files, workers } };
  };
  const stamped = await stampOf(factory, allow)().catch((error: unknown) => error);
  const picked = await roleResolver(withRole, async () => allow)(TASK, "dev").catch((error: unknown) => error);
  expect((stamped as FactoryRefused).total).toEqual({ refused: 1, ignored: 25 });
  expect((picked as FactoryRefused).total).toEqual({ refused: 1, ignored: 25 });
});
