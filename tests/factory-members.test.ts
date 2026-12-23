import { expect, test } from "bun:test";
import { IMPLICIT_POLICY } from "@/backend/org-policy.ts";
import { parseConfig } from "@/config/parse.ts";
import { sourceOf } from "@/core/definition/build.ts";
import { bindingKey } from "@/core/scm/check.ts";
import { GITHUB } from "@/core/scm/github.ts";
import type { BindingRef } from "@/core/scm/types.ts";
import { parseFactory } from "@/factory/factory-file.ts";
import type { FactoryRead } from "@/factory/types.ts";
import { currentStamp } from "@/hosted/definition-stamp.ts";
import { roleLister, roleResolver } from "@/hosted/factory-role.ts";
import { hostedStamp } from "@/hosted/hosted-stamp.ts";
import { FORGE } from "./fixtures/fake-provider.ts";

const APP: BindingRef = { provider: GITHUB, id: "101" };
const LIB: BindingRef = { provider: FORGE, id: "R-one" };
const forge = (id: string) => `codeForge: forge, instance: forge.test, id: "${id}"`;
const APP_ENTRY = '{owner: acme, name: app, id: "101"}';
const LIB_ENTRY = `{owner: acme, name: lib, ${forge("R-one")}, mirrors: [{id: "202"}]}`;

const file = (entries: string[] = [APP_ENTRY, LIB_ENTRY], version = "0.2.0+wboard.1") =>
  `schemaVersion: "${version}"\nname: Acme\nrepositories:\n${entries.map((e) => `  - ${e}\n`).join("")}` +
  "workerDefaults:\n  model: claude-sonnet-5-5\n";
const files = (factory: string) => ({
  factory,
  workers: { boss: "---\nworkerRole: foreman\n---\nRoute.\n" },
  directories: [],
  workerDirectories: {},
});

/** why is the refusals of a file read as `repo`, or none when it is a member. */
function why(factory: string, repo = "acme/app", at: BindingRef | null = APP): string[] {
  const out = parseFactory(files(factory), repo, at ?? undefined);
  return out.ok ? [] : out.refusals.map((r) => `${r.section}: ${r.reason}`);
}

test("members on two providers are each proven by their own ID (#250, #251)", () => {
  for (const at of [APP, LIB]) {
    const out = parseFactory(files(file()), "acme/anything", at);
    if (!out.ok) throw new Error(JSON.stringify(out.refusals));
    expect(out.factory.specVersion).toBe("0.2.0+wboard.1");
    const lib = `${bindingKey(LIB)} mirrored by ${bindingKey({ provider: GITHUB, id: "202" })}`;
    expect(out.factory.repositories).toEqual([lib, bindingKey(APP)].sort());
  }
});

test("a name is only a label: another ID under it is refused, and so is no ID at all", () => {
  const other = { provider: GITHUB, id: "999" };
  expect(why(file(), "Acme/App", other)).toEqual([expect.stringContaining("the name now leads to a repository")]);
  expect(why(file(), "acme/else", other)).toEqual(["repositories: does not list this repository's ID"]);
  expect(why(file(), "acme/app", null)).toEqual([expect.stringContaining("gave no ID")]);
  // The same ID on another instance or kind is another repository.
  expect(why(file(), "acme/app", { provider: { ...GITHUB, instance: "ghe.example.com" }, id: "101" })).not.toEqual([]);
  expect(why(file(), "acme/app", { provider: FORGE, id: "101" })).not.toEqual([]);
});

test("work on a mirror is refused, naming the repository that governs it", () => {
  const found = why(file(), "acme/lib", { provider: GITHUB, id: "202" });
  expect(found).toEqual(["repositories: list this copy as a mirror: acme/lib on forge.test governs it"]);
});

test("one repository listed twice, or as an entry and a mirror, is refused", () => {
  const twice = "repositories: list one repository twice, so no one binding is stated to govern it";
  const mirrored = `{owner: acme, name: lib, ${forge("R-one")}, mirrors: [{id: "101"}]}`;
  expect(why(file([APP_ENTRY, APP_ENTRY]))).toEqual([twice]);
  expect(why(file([APP_ENTRY, '{owner: new, name: label, id: "101"}']))).toEqual([twice]);
  expect(why(file([APP_ENTRY, mirrored]))).toEqual([twice]);
});

test.each([
  ["no ID", "{owner: acme, name: app}", ".id"],
  ["an unquoted ID", "{owner: acme, name: app, id: 101}", ".id"],
  ["a name as the ID", '{owner: acme, name: app, id: "acme/app"}', ".id"],
  ["an unknown entry key", '{owner: a, name: b, id: "5", branch: main}', ".branch"],
  ["a deferred that is no boolean", '{owner: a, name: b, id: "5", deferred: later}', ".deferred"],
  ["a blank owner", '{owner: " ", name: b, id: "5"}', ""],
  ["a blank name", '{owner: a, name: "", id: "5"}', ""],
  ["a forge with no instance", '{owner: a, name: b, codeForge: forge, id: "R"}', ".instance"],
  ["a bad kind", '{owner: a, name: b, codeForge: "A B", instance: forge.test, id: "R"}', ".codeForge"],
  ["a mirror with no ID", '{owner: a, name: b, id: "5", mirrors: [{codeForge: github}]}', ".id"],
  ["a mirror that is no mapping", '{owner: a, name: b, id: "5", mirrors: ["6"]}', ".mirrors"],
  ["an unknown mirror key", '{owner: a, name: b, id: "5", mirrors: [{id: "6", owner: x}]}', ".mirrors.owner"],
])("in the new version %s is refused", (_what, entry, section) => {
  expect(why(file([APP_ENTRY, entry])).map((line) => line.split(":")[0])).toContain(`repositories${section}`);
});

test("repositories that are no list are refused", () => {
  const factory = file().replace(/repositories:\n(  - .*\n)+/, "repositories: all\n");
  expect(why(factory)).toContain("repositories: must be a list");
});

test("an entry without an ID is refused as that, never read as a bare name", () => {
  const required = "repositories.id: required: the provider's own ID, as quoted text";
  expect(why(file([APP_ENTRY, "{owner: acme, name: lib}"]))).toContain(required);
});

test("the version is an exact string, and the old one reads names as before", () => {
  for (const version of ["0.2.0+wboard.2", "0.2.0+wboard.12", "0.2.0+other", "0.2.0-wboard.1", "0.3.0"]) {
    const [reason] = why(file(undefined, version));
    expect(reason).toStartWith(`schemaVersion: found ${version}, supported 0.2.0 and 0.2.0+wboard.1`);
  }
  const old = file(["{owner: acme, name: app}"], "0.2.0");
  expect(why(old, "acme/app", null)).toEqual([]);
  expect(why(file([APP_ENTRY], "0.2.0"))).toContain("repositories.id: unknown key");
});

const read = (factory: string, at: BindingRef): FactoryRead => ({
  found: true,
  sha: "a".repeat(40),
  files: files(factory),
  sources: [["factory.yaml", "b".repeat(64)]],
  at,
});
const config = async () => ({
  config: parseConfig({ org: "acme", sources: [{ project: 1 }] }),
  sourceHash: sourceOf(".github/wboard.yml", new Uint8Array()),
});

test("only the work item's own file is read, and a new label moves no definition hash", async () => {
  const seen: string[] = [];
  const stamp = (factory: string) => {
    const reader = async (repo: string) => (seen.push(repo), read(factory, APP));
    return currentStamp({ read: config, payer: async () => IMPLICIT_POLICY, factory: reader }, "acme/app#7");
  };
  const renamed = file([APP_ENTRY.replace("name: app", "name: renamed"), LIB_ENTRY]);
  expect((await stamp(renamed)).definitionHash).toBe((await stamp(file())).definitionHash);
  // Another listed repository's own factory is never read, so no second factory can claim this one.
  expect(seen).toEqual(["acme/app", "acme/app"]);
});

test("with WBOARD_FACTORY off, a stamp reads no factory and no repository", async () => {
  const urls: string[] = [];
  const fetcher = (async (url: string) => (urls.push(url), new Response("", { status: 404 }))) as never;
  const readFactory = async () => expect.unreachable("read a factory");
  const deps = { org: "acme", session: { accessToken: "t" }, fetch: fetcher, factory: false, readFactory };
  await hostedStamp(deps)("acme/app#7").catch(() => {});
  expect(urls.filter((url) => url.includes("/repos/acme/app"))).toEqual([]);
});

test("a factory's roles are read with the same proof", async () => {
  const worker = "---\nworkerRole: implement\n---\nWrite.\n";
  const found = read(file(), APP);
  if (found.found) Object.assign(found.files.workers, { coder: worker });
  const reader = async () => found;
  expect(await roleLister(reader)("acme/app#7")).toEqual({ roles: ["coder"] });
  expect((await roleResolver(reader, async () => [])("acme/app#7", "coder")).name).toBe("coder");
});
