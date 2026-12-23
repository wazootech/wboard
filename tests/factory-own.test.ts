import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { DEFAULT_ALWAYS_HUMAN } from "@/core/definition/defaults.ts";
import { FACTORY_ALWAYS_HUMAN } from "@/backend/review-policy/factory-paths.ts";
import { matchesGlob } from "@/core/definition/glob.ts";
import { readFactory } from "@/github/factory-read.ts";
import { roleLister, roleResolver } from "@/hosted/factory-role.ts";
import { factoryPin } from "@/hosted/factory-stamp.ts";
import { parseFactory } from "@/factory/factory-file.ts";

// wboard's own factory, read from this checkout by the reader a Start uses, with GitHub answered from disk.
const ROOT = join(import.meta.dir, "..");
const REPO = "wazootech/wboard";
const TASK = `${REPO}#440`;
const bytes = (path: string) => readFileSync(join(ROOT, path));
const WORKERS = readdirSync(join(ROOT, "workers"));
const FILES = ["factory.yaml", ...WORKERS.map((name) => `workers/${name}/worker.md`)];

const tree = () => [
  ...readdirSync(ROOT)
    .filter((path) => statSync(join(ROOT, path)).isDirectory())
    .map((path) => ({ path, type: "tree", mode: "040000" })),
  ...WORKERS.flatMap((name) => readdirSync(join(ROOT, "workers", name)).map((file) => `workers/${name}/${file}`))
    .concat("factory.yaml")
    .filter((path) => existsSync(join(ROOT, path)))
    .map((path) => ({ path, type: "blob", mode: "100644", size: bytes(path).length })),
];

/** ID is wboard's own repository ID on GitHub, which factory.yaml names (#250). */
const ID = 1488826987;
let id = ID;

const github = async (url: string | URL | Request): Promise<Response> => {
  const { pathname } = new URL(String(url));
  const path = pathname.replace(`/repos/${REPO}`, "");
  if (path === "") return Response.json({ default_branch: "main", id });
  if (path.startsWith("/commits/")) return Response.json({ sha: "abc", commit: { tree: { sha: "def" } } });
  if (path.startsWith("/git/trees/")) return Response.json({ truncated: false, tree: tree() });
  return new Response(bytes(path.replace("/contents/", "")));
};
const read = () => readFactory(REPO, "token", github);

/** ALLOW is the model allowlist `wboard.example.yml` shows, which is commented out there. */
const ALLOW: string[] = parse(
  readFileSync(join(ROOT, "wboard.example.yml"), "utf8")
    .match(/^# models:\n(?:#  .*\n)+/m)![0]
    .replace(/^# /gm, ""),
).models.allow;

test("wboard's own factory is read whole: nothing is refused and nothing is ignored (#440)", async () => {
  const found = await read();
  if (!found.found) throw new Error("no factory.yaml");
  const parsed = parseFactory(found.files, REPO, found.at);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.refusals));
  const { factory } = parsed;
  expect(factory.ignored).toEqual([]);
  expect(factory.repositories).toEqual([JSON.stringify(["github", "github.com", String(ID)])]);
  expect(factory.coordinator).toBe("foreman");
  expect(factory.roles.map((role) => [role.name, role.kind, role.model])).toEqual([
    ["coder", "implement", "claude-sonnet-5-6"],
    ["foreman", "foreman", "claude-sonnet-5-6"],
    ["reviewer", "review", "claude-opus-5-6"],
  ]);
  const stamp = { name: "wboard", specVersion: "0.2.0+wboard.1", ignored: [], foreman: "foreman" };
  expect((await factoryPin(read, TASK, ALLOW))?.stamp).toEqual(stamp);
});

test("another repository under wboard's name is refused, since the factory names it by ID (#250)", async () => {
  id = ID + 1;
  try {
    await expect(factoryPin(read, TASK, ALLOW)).rejects.toThrow("repositories");
  } finally {
    id = ID;
  }
});

test("only the coder and the reviewer can be started, never the foreman (#440)", async () => {
  expect(await roleLister(read)(TASK)).toEqual({ roles: ["coder", "reviewer"] });
  const resolve = roleResolver(read, async () => ALLOW);
  await expect(resolve(TASK, "foreman")).rejects.toThrow("is the foreman, which is not startable");
  expect((await resolve(TASK, "coder")).model).toBe("claude-sonnet-5-6");
});

test("every factory file needs a person to merge (#440)", () => {
  const globs = [...DEFAULT_ALWAYS_HUMAN, ...FACTORY_ALWAYS_HUMAN];
  expect(FILES.filter((path) => !globs.some((glob) => matchesGlob(path, glob)))).toEqual([]);
});
