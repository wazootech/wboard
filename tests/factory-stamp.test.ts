import { expect, test } from "bun:test";
import { IMPLICIT_POLICY } from "@/backend/org-policy.ts";
import { parseConfig } from "@/config/parse.ts";
import { sourceOf } from "@/core/definition/build.ts";
import type { FactoryRead } from "@/factory/types.ts";
import { currentStamp } from "@/hosted/definition-stamp.ts";
import { FactoryRefused, factoryFlagOn } from "@/hosted/factory-stamp.ts";

const TASK = "acme/app#7";
const BASE = `schemaVersion: "0.2.0"
name: Acme
repositories:
  - owner: acme
    name: app
workerDefaults:
  model: claude-sonnet-5-5
`;
const FOREMAN = "---\nworkerRole: foreman\n---\nRoute.\n";
const found = (factory: string): FactoryRead => ({
  found: true,
  sha: "a".repeat(40),
  files: { factory, workers: { boss: FOREMAN }, directories: [], workerDirectories: {} },
  sources: [["factory.yaml", "b".repeat(64)]],
});
const stamp = (factory?: (repo: string) => Promise<FactoryRead>, allow: string[] = [], task = TASK) =>
  currentStamp(
    {
      read: async () => ({
        config: parseConfig({ org: "acme", sources: [{ project: 1 }], ...(allow.length ? { models: { allow } } : {}) }),
        sourceHash: sourceOf(".github/wboard.yml", new TextEncoder().encode("a: 1")),
      }),
      payer: async () => IMPLICIT_POLICY,
      factory,
    },
    task,
  );

test("the flag is on only for `on`", () => {
  const flags = [undefined, "off", "1", " ON "].map(factoryFlagOn);
  expect(flags).toEqual([false, false, false, true]);
});

test("no reader makes no call; no factory gives the same stamp", async () => {
  const plain = await stamp();
  let calls = 0;
  const none = await stamp(async () => {
    calls++;
    return { found: false };
  });
  expect(none).toEqual({ ...plain, noFactory: true });
  expect(calls).toBe(1);
  expect(plain.factory).toBeUndefined();
});

test("a factory changes the definition hash, adds one source and the factory stamp", async () => {
  const plain = await stamp();
  const governed = await stamp(async () => found(BASE));
  expect(governed.definitionHash).not.toBe(plain.definitionHash);
  expect(governed.envelopeHash).toBe(plain.envelopeHash);
  expect(governed.sourceHashes).toHaveLength(2);
  expect(governed.factory).toMatchObject({ name: "Acme", specVersion: "0.2.0" });
});

test("a factory stamp needs a work item", async () => {
  let called = 0;
  await expect(
    currentStamp({
      read: async () => ({
        config: parseConfig({ org: "acme", sources: [{ project: 1 }] }),
        sourceHash: sourceOf(".github/wboard.yml", new TextEncoder().encode("a: 1")),
      }),
      payer: async () => IMPLICIT_POLICY,
      factory: async () => {
        called += 1;
        return {
          found: false,
          sha: "",
          files: { factory: "", workers: {}, directories: [], workerDirectories: {} },
          sources: [],
        };
      },
    }),
  ).rejects.toThrow("a factory stamp needs a work item");
  expect(called).toBe(0);
});

test("only the work item's own repository is read", async () => {
  const seen: string[] = [];
  await stamp(
    async (repo) => {
      seen.push(repo);
      return { found: false };
    },
    [],
    "acme/other#3",
  );
  expect(seen).toEqual(["acme/other"]);
});

test("an invalid factory, or a model outside models.allow, refuses", async () => {
  await expect(stamp(async () => found(`${BASE}hooks: []\n`))).rejects.toBeInstanceOf(FactoryRefused);
  await expect(stamp(async () => found(BASE), ["claude-opus-5-5"])).rejects.toThrow("models.allow");
});

test("a refusal carries the repository, the commit, and the refused and ignored names", async () => {
  const refused = await stamp(async () => found(`${BASE}hooks: []\nx-foo: 1\n`)).catch((e: unknown) => e);
  expect(refused).toBeInstanceOf(FactoryRefused);
  const { repo, sha, ignored, refusals } = refused as FactoryRefused;
  expect(repo).toBe("acme/app");
  expect(sha).toBe("a".repeat(40));
  expect(ignored).toEqual(["x-foo"]);
  expect(refusals.map((r) => r.section)).toContain("hooks");
  const denied = await stamp(async () => found(`${BASE}x-bar: 1\n`), ["claude-opus-5-5"]).catch((e: unknown) => e);
  const model = denied as FactoryRefused;
  expect([model.repo, model.sha, model.ignored]).toEqual(["acme/app", "a".repeat(40), ["x-bar"]]);
  expect(model.refusals[0]?.section).toBe("workers/boss");
});

test("a failed read refuses and never reads as no factory", async () => {
  await expect(
    stamp(async () => {
      throw new Error("could not read the factory: the repository returned HTTP 500");
    }),
  ).rejects.toThrow("HTTP 500");
});
