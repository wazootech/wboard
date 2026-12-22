import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { CapabilityError, profileProblem } from "@/core/scm/capability.ts";
import { repoRefProblem } from "@/core/scm/check.ts";
import { commit, newForge, push, tipOf } from "./fixtures/fake-forge.ts";
import { FORGE_PROFILE, forgeDirectory, forgeProvider, forgeRepoReader } from "./fixtures/fake-provider.ts";

const open = async () => {
  const forge = newForge();
  const directory = forgeDirectory(forge);
  const repo = (await directory.resolve("Acme/App"))!;
  const { read, write } = forgeProvider(forge);
  return { forge, directory, repo, read, write, change: { repo, id: "9" } };
};

test("the fake's profile and references pass the contract's checks (#251)", async () => {
  expect(profileProblem(FORGE_PROFILE)).toBeUndefined();
  const { repo, directory, read } = await open();
  expect(repoRefProblem(repo)).toBeUndefined();
  expect(directory.locatorOf(repo)).toBe("acme/app");
  await expect(read.pollEvents(null, 1)).rejects.toBeInstanceOf(CapabilityError);
});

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

test("the fake merges only the head it is asked for (#251)", async () => {
  const { forge, write, change, repo, read } = await open();
  const stale = { repo, id: commit(forge, undefined, {}) };
  expect(await write.merge({ change, expect: stale })).toMatchObject({ ok: false, refusal: "refused" });
  const head = { repo, id: tipOf(forge, "wboard-7") };
  expect(await write.merge({ change, expect: head })).toMatchObject({ ok: true });
  expect((await read.readChange(change)).status).toBe("merged");
});

test("the fake assigns a free item once, and a seal can read what was pushed (#251)", async () => {
  const { forge, directory, repo, write } = await open();
  const item = { repo, kind: "issue" as const, id: "7" };
  const assign = () => write.assign({ item, account: "ada", handle: "ada", onlyIfFree: true });
  const assigned = [await assign(), await assign()];
  expect(assigned).toMatchObject([{ value: { assigned: true } }, { value: { assigned: false } }]);
  const scope = forgeRepoReader(forge, directory).scope(repo);
  const head = (await scope.branchHead("wboard-7"))!;
  expect(await scope.compare("main", head)).toMatchObject({ expected: 1, files: [{ filename: "src/x.ts" }] });
});

test("the fake imports nothing from the GitHub adapter (#251)", () => {
  for (const file of ["fake-forge.ts", "fake-provider.ts"])
    expect(readFileSync(`tests/fixtures/${file}`, "utf8")).not.toContain("@/github/");
});
