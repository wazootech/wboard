import { expect, test } from "bun:test";
import type { Fetch } from "@/core/fetch.ts";
import { readFactory } from "@/github/factory-read.ts";

const SHA = "c0ffee";
const FACTORY = 'schemaVersion: "0.2.0"\r\nname: Acme\r\n';
const WORKER = "---\nworkerRole: foreman\n---\nRoute.\n";

interface World {
  contents404?: boolean;
  repo?: number;
  tree?: unknown[];
  truncated?: boolean;
  fail?: string;
  calls: string[];
}

function fake(world: World): Fetch {
  return async (url) => {
    world.calls.push(url);
    const path = url.replace("https://api.github.com/repos/acme/app", "");
    const reply = (body: unknown, status = 200) =>
      new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
    if (world.fail && path.includes(world.fail)) return reply("no", 500);
    if (path === "/contents/factory.yaml") return world.contents404 ? reply("", 404) : reply({});
    if (path === "") return world.repo ? reply("", world.repo) : reply({ default_branch: "main" });
    if (path === "/commits/main") return reply({ sha: SHA, commit: { tree: { sha: "t1" } } });
    if (path === "/git/trees/t1?recursive=1")
      return reply({
        truncated: world.truncated ?? false,
        tree: world.tree ?? [
          { path: "factory.yaml", mode: "100644", type: "blob" },
          { path: "workers", mode: "040000", type: "tree" },
          { path: "workers/boss", mode: "040000", type: "tree" },
          { path: "workers/boss/worker.md", mode: "100644", type: "blob" },
          { path: "workers/boss/skills", mode: "040000", type: "tree" },
        ],
      });
    if (path === `/contents/factory.yaml?ref=${SHA}`) return reply(FACTORY);
    if (path === `/contents/workers/boss/worker.md?ref=${SHA}`) return reply(WORKER);
    return reply("", 404);
  };
}

const read = (world: World) => readFactory("acme/app", "tok", fake(world));

test("reads every file at one commit", async () => {
  const world: World = { calls: [] };
  const out = await read(world);
  if (!out.found) throw new Error("expected a factory");
  expect(out.sha).toBe(SHA);
  expect(out.files.factory).toBe(FACTORY);
  expect(out.files.workers).toEqual({ boss: WORKER });
  expect(out.files.directories).toEqual(["workers"]);
  expect(out.files.workerDirectories).toEqual({ boss: ["skills"] });
  expect(out.sources.map(([path]) => path)).toEqual(["factory.yaml", "workers/boss/worker.md"]);
  expect(out.sources[0]?.[1]).toMatch(/^[0-9a-f]{64}$/);
  expect(world.calls.filter((url) => url.includes("?ref=")).every((url) => url.endsWith(`?ref=${SHA}`))).toBe(true);
});

test("a 404 on the file while the repository reads is absent", async () => {
  expect(await read({ calls: [], contents404: true })).toEqual({ found: false });
});

test("a 404 on both refuses", async () => {
  await expect(read({ calls: [], contents404: true, repo: 404 })).rejects.toThrow("HTTP 404");
});

test("another failure on the repository after a 404 throws", async () => {
  await expect(read({ calls: [], contents404: true, repo: 403 })).rejects.toThrow("HTTP 403");
});

test("other failures throw naming the status", async () => {
  for (const fail of ["/commits/main", "t1?recursive", "workers/boss/worker.md"])
    await expect(read({ calls: [], fail })).rejects.toThrow("HTTP 500");
});

test("a truncated tree throws", async () => {
  await expect(read({ calls: [], truncated: true })).rejects.toThrow("truncated");
});

test("a symlink or submodule on a read path throws", async () => {
  for (const bad of [
    { path: "factory.yaml", mode: "120000", type: "blob" },
    { path: "workers/boss/worker.md", mode: "120000", type: "blob" },
    { path: "workers/ext", mode: "160000", type: "commit" },
  ]) {
    const tree = [{ path: "factory.yaml", mode: "100644", type: "blob" }, bad];
    await expect(read({ calls: [], tree })).rejects.toThrow("symlink or submodule");
  }
});

test("a factory.yaml missing from the pinned tree throws", async () => {
  await expect(read({ calls: [], tree: [] })).rejects.toThrow("not a file");
});
