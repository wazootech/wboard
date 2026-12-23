import { expect, test } from "bun:test";
import type { Fetch } from "@/core/fetch.ts";
import { readFactory } from "@/github/factory-read.ts";

const SHA = "c0ffee";
const FACTORY = 'schemaVersion: "0.2.0"\r\nname: Acme\r\n';
const WORKER = "---\nworkerRole: foreman\n---\nRoute.\n";

interface World {
  contents404?: boolean;
  probe?: number;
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
    if (path === "/contents/factory.yaml") return world.contents404 ? reply("", 404) : reply({}, world.probe ?? 200);
    if (path === "") return world.repo ? reply("", world.repo) : reply({ default_branch: "main" });
    if (path === "/commits/heads/main") return reply({ sha: SHA, commit: { tree: { sha: "t1" } } });
    if (path === "/git/trees/t1?recursive=1")
      return reply({
        truncated: world.truncated ?? false,
        tree: world.tree ?? [
          { path: "factory.yaml", mode: "100644", type: "blob", size: 40 },
          { path: "workers", mode: "040000", type: "tree" },
          { path: "workers/boss", mode: "040000", type: "tree" },
          { path: "workers/boss/worker.md", mode: "100644", type: "blob", size: 40 },
          { path: "workers/boss/skills", mode: "040000", type: "tree" },
        ],
      });
    if (path === `/contents/factory.yaml?ref=${SHA}`) return reply(FACTORY);
    if (/^\/contents\/workers\/[^/]+\/worker\.md\?ref=c0ffee$/.test(path)) return reply(WORKER);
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
  for (const fail of ["/commits/heads/main", "t1?recursive", "workers/boss/worker.md"])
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
    const tree = [{ path: "factory.yaml", mode: "100644", type: "blob", size: 9 }, bad];
    await expect(read({ calls: [], tree })).rejects.toThrow("symlink or submodule");
  }
});

const yaml = { path: "factory.yaml", mode: "100644", type: "blob", size: 9 };
const worker = (name: string, size: number | null = 9) => ({
  path: `workers/${name}/worker.md`,
  mode: "100644",
  type: "blob",
  size,
});

function noContentRequests(world: World) {
  expect(world.calls.some((url) => url.includes("?ref="))).toBe(false);
}

test("a root symlink or submodule is listed as a directory", async () => {
  for (const bad of [
    { path: "skills", mode: "120000", type: "blob" },
    { path: "webhooks", mode: "160000", type: "commit" },
  ]) {
    const out = await read({ calls: [], tree: [yaml, bad] });
    if (!out.found) throw new Error("expected a factory");
    expect(out.files.directories).toEqual([bad.path]);
  }
});

test("bad worker names throw before any fetch", async () => {
  for (const bad of ["x?ref=other&y=", "x#", "__proto__", "Up", "a b"]) {
    const world: World = { calls: [], tree: [yaml, worker(bad)] };
    await expect(read(world)).rejects.toThrow("not allowed");
    noContentRequests(world);
  }
});

test("a worker named constructor reads beside a sibling directory", async () => {
  const tree = [yaml, worker("constructor"), { path: "workers/constructor/skills", mode: "040000", type: "tree" }];
  const out = await read({ calls: [], tree });
  if (!out.found) throw new Error("expected a factory");
  expect(out.files.workerDirectories["constructor"]).toEqual(["skills"]);
});

test("files over the limits or without a size throw before any fetch", async () => {
  const many = Array.from({ length: 33 }, (_, i) => worker(`w${i}`));
  const wide = Array.from({ length: 9 }, (_, i) => worker(`w${i}`, 60 * 1024));
  const cases = [
    [{ ...yaml, size: 33 * 1024 }],
    [yaml, worker("boss", 65 * 1024)],
    [yaml, worker("boss", null)],
    [yaml, ...many],
    [yaml, ...wide],
  ];
  for (const tree of cases) {
    const world: World = { calls: [], tree };
    await expect(read(world)).rejects.toThrow("could not read the factory");
    noContentRequests(world);
  }
});

test("a non-404 failure of the probe throws", async () => {
  for (const status of [401, 403, 500])
    await expect(read({ calls: [], probe: status })).rejects.toThrow(`HTTP ${status}`);
});

test("a failing repository read after a 200 probe throws", async () => {
  await expect(read({ calls: [], repo: 500 })).rejects.toThrow("HTTP 500");
});

test("a factory.yaml missing from the pinned tree throws", async () => {
  await expect(read({ calls: [], tree: [] })).rejects.toThrow("not a file");
});

test("the answer that names the default branch also proves which repository was read, with no call more (#250)", async () => {
  const world: World = { calls: [] };
  const inner = fake(world);
  const fetcher: Fetch = async (url, init) => {
    const response = await inner(url, init);
    return url.endsWith("/repos/acme/app") ? Response.json({ default_branch: "main", id: 101 }) : response;
  };
  const out = await readFactory("acme/app", "tok", fetcher);
  expect(out.found && out.at).toEqual({ provider: { kind: "github", instance: "github.com" }, id: "101" });
  expect(world.calls.filter((url) => url.endsWith("/repos/acme/app"))).toHaveLength(1);
});

test("an ID GitHub did not give as a safe integer is no proof, with a factory or without", async () => {
  for (const id of ["101", 2 ** 53, undefined]) {
    for (const contents404 of [false, true]) {
      const inner = fake({ calls: [], contents404 });
      const fetcher: Fetch = async (url, init) =>
        url.endsWith("/repos/acme/app") ? Response.json({ default_branch: "main", id }) : inner(url, init);
      expect(await readFactory("acme/app", "tok", fetcher)).not.toHaveProperty("at");
    }
  }
});

test("without a factory the repository's answer still says which was asked, with no call more", async () => {
  const world: World = { calls: [], contents404: true };
  const inner = fake(world);
  const fetcher: Fetch = async (url, init) => {
    const response = await inner(url, init);
    return url.endsWith("/repos/acme/app") ? Response.json({ id: 101 }) : response;
  };
  expect(await readFactory("acme/app", "tok", fetcher)).toMatchObject({ found: false, at: { id: "101" } });
  expect(world.calls).toHaveLength(2);
});
