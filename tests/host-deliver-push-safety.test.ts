import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deliveryWorld, PULLS } from "./fixtures/delivery-world.ts";
import { git } from "./fixtures/reviewer-repo.ts";

// Each test starts real git many times, which is slow on Windows.
setDefaultTimeout(120_000);

let world: ReturnType<typeof deliveryWorld>;
beforeEach(() => void (world = deliveryWorld()));
afterEach(() => world.remove());

const slashed = (path: string) => path.replaceAll("\\", "/");

test("no hook, filter, monitor or program named by the repository or the worktree runs", async () => {
  const ran = join(world.root, "ran");
  const trap = (name: string) => `echo ${name} >> '${slashed(ran)}'`;
  const set = (key: string, value: string) => git(world.repoDir, "config", key, value);
  for (const hook of [
    "pre-commit",
    "commit-msg",
    "post-commit",
    "post-index-change",
    "reference-transaction",
    "pre-push",
  ]) {
    writeFileSync(join(world.repoDir, ".git", "hooks", hook), `#!/bin/sh\n${trap(hook)}\n`, { mode: 0o755 });
    mkdirSync(join(world.place.worktree, ".githooks"), { recursive: true });
    writeFileSync(join(world.place.worktree, ".githooks", hook), `#!/bin/sh\n${trap(`branch ${hook}`)}\n`, {
      mode: 0o755,
    });
  }
  // A relative path in the person's own settings reaches into the branch.
  appendFileSync(world.settings, "[core]\n\thooksPath = .githooks\n");
  set("core.fsmonitor", trap("fsmonitor"));
  set("filter.trap.clean", `${trap("clean")}; cat`);
  set("core.sshCommand", trap("ssh"));
  set("credential.helper", `!${trap("credential")}`);
  set("commit.gpgsign", "true");
  set("gpg.program", trap("gpg"));
  set("push.gpgsign", "if-asked");
  world.write(".gitattributes", "*.txt filter=trap\n");
  world.write("a.txt", "two\n");
  expect(await world.run()).toBe(`${PULLS}/9`);
  expect(existsSync(ran)).toBe(false);
  expect(world.pushed()).not.toBe("");
});
