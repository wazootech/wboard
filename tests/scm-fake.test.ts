import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { newForge, push } from "./fixtures/fake-forge.ts";
import { forgeDirectory, forgeProvider, forgeRepoReader } from "./fixtures/fake-provider.ts";

const open = async () => {
  const forge = newForge();
  const directory = forgeDirectory(forge);
  const repo = (await directory.resolve("Acme/App"))!;
  const { read } = forgeProvider(forge);
  return { forge, directory, repo, read, change: { repo, id: "9" } };
};

test("the fake's reads follow its data (#251)", async () => {
  const { forge, read, change, repo } = await open();
  const before = await read.readChange(change);
  push(forge, "wboard-7", { "src/y.ts": "y" });
  const after = await read.readChange(change);
  expect(after.pin.head.id).not.toBe(before.pin.head.id);
  expect(after.changedCount).toEqual({ state: "present", value: 2 });
  expect((await read.readChangedFiles(after.pin, 1)).state).toBe("unknown");
  push(forge, "main", { "docs/other.md": "o", "README.md": "newer" });
  const tip = (await read.readBranchTip(repo, "main")) as { value: { repo: typeof repo; id: string } };
  expect(await read.readBaseChanges(after.pin.base, tip.value)).toEqual({
    paths: ["README.md", "docs/other.md"],
    cut: false,
  });
  // A three-dot diff: what the base gained is not part of the change.
  expect(await read.readDiff((await read.readChange(change)).pin)).not.toContain("README.md");
});

test("a seal can read what was pushed to the fake (#251)", async () => {
  const { forge, directory, repo } = await open();
  const scope = forgeRepoReader(forge, directory).scope(repo);
  const head = (await scope.branchHead("wboard-7"))!;
  expect(await scope.compare("main", head)).toMatchObject({ expected: 1, files: [{ filename: "src/x.ts" }] });
});

test("the fake imports nothing from the GitHub adapter (#251)", () => {
  for (const file of ["fake-forge.ts", "fake-provider.ts"])
    expect(readFileSync(`tests/fixtures/${file}`, "utf8")).not.toContain("@/github/");
});
