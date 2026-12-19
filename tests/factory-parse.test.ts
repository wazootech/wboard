import { expect, test } from "bun:test";
import Ajv2020 from "ajv/dist/2020";
import { readFileSync } from "node:fs";
import { parse as parseYamlText } from "yaml";
import { DEFAULTS_TABLE, FACTORY_TABLE, HARNESS_TABLE, WORKER_TABLE } from "@/factory/classify.ts";
import { parseFactory } from "@/factory/factory-file.ts";
import type { FactoryFiles } from "@/factory/types.ts";

const REPO = "acme/app";
const BASE = `schemaVersion: "0.2.0"
name: Acme
repositories:
  - owner: acme
    name: app
workerDefaults:
  model: claude-sonnet-5-5
`;
const FOREMAN = "---\nworkerRole: foreman\n---\nRoute.\n";
const WORKER = "---\nworkerRole: implement\n---\nWrite code.\n";

function files(factory: string, workers: Record<string, string> = { boss: FOREMAN }, directories: string[] = []) {
  return { factory, workers, directories } satisfies FactoryFiles;
}

function sections(input: FactoryFiles): string[] {
  const out = parseFactory(input, REPO);
  return out.ok ? [] : out.refusals.map((item) => item.section);
}

const REFUSED: Array<[string, string, Partial<FactoryFiles>?]> = [
  ["blueprint", `${BASE}blueprint:\n  worker: boss\n`],
  ["hooks", `${BASE}hooks: []\n`],
  ["secrets", `${BASE}secrets: [TOKEN]\n`],
  ["mcpServers", `${BASE}mcpServers:\n  a:\n    url: https://example.com\n`],
  ["networkPolicy", `${BASE}networkPolicy: {}\n`],
  ["cloudProviders", `${BASE}cloudProviders:\n  aws:\n    roleArn: arn\n`],
  ["integrations", `${BASE}integrations:\n  - type: slack\n`],
  ["scorerDefaults", `${BASE}scorerDefaults:\n  model: m\n`],
  ["codeForges", `${BASE}codeForges: [github, gitlab]\n`],
  ["unknownKey", `${BASE}unknownKey: 1\n`],
  ["workerDefaults.runner", BASE.replace("workerDefaults:", "workerDefaults:\n  runner: big")],
  ["workerDefaults.hooks", BASE.replace("workerDefaults:", "workerDefaults:\n  hooks: []")],
  ["workerDefaults.secrets", BASE.replace("workerDefaults:", "workerDefaults:\n  secrets: [A]")],
  ["workerDefaults.harness.type", BASE.replace(/  model: .*\n/, "  harness:\n    type: codex\n    model: m\n")],
  [
    "workerDefaults.harness.reasoningLevel",
    BASE.replace(/  model: .*\n/, "  harness: {type: claude-code, model: m, reasoningLevel: high}\n"),
  ],
  [
    "workerDefaults.harness.auth",
    BASE.replace(/  model: .*\n/, "  harness: {type: claude-code, model: m, auth: {source: environment}}\n"),
  ],
  ["workerDefaults.model", BASE.replace("claude-sonnet-5-5", '""')],
  ["repositories", BASE.replace("name: app", "name: other")],
  ["automations/", BASE, { directories: ["automations"] }],
  ["skills/", BASE, { directories: ["skills"] }],
  ["scorers/", BASE, { directories: ["scorers"] }],
  ["benchmarks/", BASE, { directories: ["benchmarks"] }],
  ["webhooks/", BASE, { directories: ["webhooks"] }],
  ["workers/boss:extends", BASE, { workers: { boss: "---\nworkerRole: foreman\nextends: warp/a/b@1\n---\n" } }],
  ["workers/boss:params", BASE, { workers: { boss: "---\nworkerRole: foreman\nparams: {a: b}\n---\n" } }],
  ["workers/boss:runner", BASE, { workers: { boss: "---\nworkerRole: foreman\nrunner: big\n---\n" } }],
  ["workers/boss:hooks", BASE, { workers: { boss: "---\nworkerRole: foreman\nhooks: []\n---\n" } }],
  ["workers/boss:networkPolicy", BASE, { workers: { boss: "---\nworkerRole: foreman\nnetworkPolicy: {}\n---\n" } }],
  ["workers/boss:secrets", BASE, { workers: { boss: "---\nworkerRole: foreman\nsecrets: [A]\n---\n" } }],
  [
    "workers/boss:mcpServers",
    BASE,
    { workers: { boss: "---\nworkerRole: foreman\nmcpServers: {a: {url: https://x.io}}\n---\n" } },
  ],
  [
    "workers/boss:requiredRepos",
    BASE,
    { workers: { boss: "---\nworkerRole: foreman\nrequiredRepos: [{owner: a, name: b}]\n---\n" } },
  ],
  ["workers/boss:model", BASE, { workers: { boss: "---\nworkerRole: foreman\nmodel: a\nharness: {model: b}\n---\n" } }],
  ["workers/boss:harness.type", BASE, { workers: { boss: "---\nworkerRole: foreman\nharness: {type: codex}\n---\n" } }],
  [
    "workers/boss:harness.auth",
    BASE,
    { workers: { boss: "---\nworkerRole: foreman\nharness: {auth: {source: environment}}\n---\n" } },
  ],
  [
    "workers/boss:harness.reasoningLevel",
    BASE,
    { workers: { boss: "---\nworkerRole: foreman\nharness: {reasoningLevel: low}\n---\n" } },
  ],
  ["workers/boss:spawnableBy", BASE, { workers: { boss: "---\nworkerRole: foreman\nspawnableBy: [ghost]\n---\n" } }],
  ["workers/boss:mystery", BASE, { workers: { boss: "---\nworkerRole: foreman\nmystery: 1\n---\n" } }],
  ["workers/boss/worker.md", BASE, { workers: { boss: "---\nworkerRole: foreman\n" } }],
  ["workers", BASE, { workers: { boss: WORKER } }],
  ["workers", BASE, { workers: { boss: FOREMAN, other: FOREMAN } }],
];

test.each(REFUSED)("refuses %s", (section, factory, extra = {}) => {
  expect(sections({ ...files(factory), ...extra })).toContain(section);
});

test("warns and ignores what cannot change execution, by name", () => {
  const out = parseFactory(
    files(`${BASE}description: hi\nx-note: 1\n`, { boss: "---\nworkerRole: foreman\ndescription: d\nx-a: 1\n---\n" }, [
      "runners",
    ]),
    REPO,
  );
  expect(out.ok && out.factory.ignored).toEqual(
    ["description", "runners/", "workers/boss/description", "workers/boss/x-a", "x-note"].sort(),
  );
});

test("resolves roles, the model cascade and the coordinator", () => {
  const workers = {
    boss: FOREMAN,
    dev: "---\nworkerRole: implement\nmodel: claude-opus-5-5\nspawnableBy: [boss]\n---\nWrite.\r\n",
    qa: "---\nworkerRole: review\nharness: {type: claude-code}\n---\n",
    plain: "---\nmodel: null\n---\n",
  };
  const out = parseFactory(files(BASE, workers), REPO);
  if (!out.ok) throw new Error(JSON.stringify(out.refusals));
  expect(out.factory.coordinator).toBe("boss");
  expect(out.factory.repositories).toEqual(["acme/app"]);
  expect(out.factory.roles.map((r) => [r.name, r.kind, r.model])).toEqual([
    ["boss", "foreman", "claude-sonnet-5-5"],
    ["dev", "implement", "claude-opus-5-5"],
    ["plain", "custom", "claude-sonnet-5-5"],
    ["qa", "review", "claude-sonnet-5-5"],
  ]);
  expect(out.factory.roles[1]?.spawnableBy).toEqual(["boss"]);
  const lfOut = parseFactory(files(BASE, { ...workers, dev: workers.dev.replace("\r\n", "\n") }), REPO);
  expect(lfOut.ok && lfOut.factory.roles[1]?.promptHash).toBe(out.factory.roles[1]?.promptHash);
});

test("records repositories on other forges without governing", () => {
  const more = BASE.replace("workerDefaults", "  - owner: x\n    name: y\n    codeForge: gitlab\nworkerDefaults");
  const out = parseFactory(files(more), REPO);
  expect(out.ok && out.factory.repositories).toEqual(["acme/app", "gitlab:x/y"]);
});

test("refuses an unknown version naming found and supported, even 0.1", () => {
  for (const version of ["0.1", "0.2.1", "1.0.0"]) {
    const out = parseFactory(files(BASE.replace("0.2.0", version)), REPO);
    expect(!out.ok && out.refusals[0]?.reason).toBe(`found ${version}, supported 0.2.0`);
  }
});

test("refuses a duplicate key, an alias, deep nesting and over-limit files", () => {
  expect(sections(files(`${BASE}name: Twice\n`))).toEqual(["factory.yaml"]);
  expect(sections(files(`${BASE}x-a: &a 1\nx-b: *a\n`))).toEqual(["factory.yaml"]);
  expect(sections(files(`${BASE}x-deep: ${"[".repeat(9)}${"]".repeat(9)}\n`))).toEqual(["factory.yaml"]);
  expect(sections(files(`${BASE}x-big: ${"a".repeat(33 * 1024)}\n`))).toEqual(["factory.yaml"]);
  expect(sections(files(BASE, { boss: FOREMAN + "a".repeat(65 * 1024) }))).toEqual(["workers/boss/worker.md"]);
  expect(sections(files(BASE, { "Bad Name": FOREMAN }))).toContain("workers/Bad?Name");
  const many = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`w${i}`, FOREMAN]));
  expect(sections(files(BASE, many))).toContain("workers");
  const fat = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`w${i}`, FOREMAN + "a".repeat(60 * 1024)]));
  expect(sections(files(BASE, fat))).toContain("factory");
});

test("a refusal never quotes a file value", () => {
  const out = parseFactory(files(`${BASE}secrets: [SUPER-SECRET-VALUE]\nx-ok: 1\nbad key!: 1\n`), REPO);
  expect(JSON.stringify(out)).not.toContain("SUPER-SECRET");
  expect(JSON.stringify(out)).toContain("bad?key?");
});

// The vendored schemas (tests/fixtures/ofs-0.2.0) check the parser: accepted means valid, invalid means refused.
const read = (name: string) => JSON.parse(readFileSync(`tests/fixtures/ofs-0.2.0/${name}.schema.json`, "utf8"));
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addSchema(read("common"));
const factorySchema = ajv.compile(read("factory"));
const workerSchema = ajv.compile(read("worker"));

test("parser-accepted files are schema-valid", () => {
  expect(factorySchema(parseYamlText(BASE))).toBe(true);
  expect(workerSchema({ workerRole: "implement", spawnableBy: ["boss"], harness: { type: "claude-code" } })).toBe(true);
  expect(parseFactory(files(BASE), REPO).ok).toBe(true);
});

test("schema-invalid files are refused", () => {
  const bad = [
    BASE.replace("name: Acme\n", ""),
    `${BASE}unknownKey: 1\n`,
    BASE.replace(/  model: .*\n/, "  model: a\n  harness: {type: claude-code, model: b}\n"),
    BASE.replace("repositories:", "extra: 1\nrepositories:"),
  ];
  for (const text of bad) {
    expect(factorySchema(parseYamlText(text))).toBe(false);
    expect(parseFactory(files(text), REPO).ok).toBe(false);
  }
  expect(workerSchema({ model: "a", harness: { model: "b" } })).toBe(false);
  expect(workerSchema({ nope: 1 })).toBe(false);
});

test("every property the schemas define is in a classification table", () => {
  const props = (schema: { properties: Record<string, unknown> }) => Object.keys(schema.properties).sort();
  const factory = read("factory");
  expect(props(factory)).toEqual(Object.keys(FACTORY_TABLE).sort());
  expect(props(factory.properties.workerDefaults)).toEqual(Object.keys(DEFAULTS_TABLE).sort());
  expect(props(read("worker"))).toEqual(Object.keys(WORKER_TABLE).sort());
  expect(Object.keys(read("common").$defs.harnessCommon.properties).sort()).toEqual(Object.keys(HARNESS_TABLE).sort());
});
