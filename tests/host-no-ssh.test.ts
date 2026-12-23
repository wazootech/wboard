import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withoutCredentials } from "@/host/no-credentials.ts";

// Real git is slow to start on Windows.
setDefaultTimeout(60_000);

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "wboard-no-ssh-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a reviewer's git cannot reach an SSH remote, whatever ssh program is set", () => {
  const marker = join(dir, "ssh-ran").replaceAll("\\", "/");
  const env = { ...process.env, GIT_SSH: "not-used", ...withoutCredentials(dir) };
  const args = ["-c", `core.sshCommand=echo > "${marker}";`, "ls-remote", "git@example.invalid:a/b"];
  const ran = spawnSync("git", args, { cwd: dir, env, encoding: "utf8" });
  expect(ran.status).not.toBe(0);
  expect(ran.stderr).toContain("no git over SSH");
  expect(existsSync(marker)).toBe(false);
});

test("what a reviewer writes to its global git config is gone before the next review", () => {
  const file = withoutCredentials(dir).GIT_CONFIG_GLOBAL as string;
  writeFileSync(file, "[core]\n\thooksPath = planted\n");
  withoutCredentials(dir);
  expect(readFileSync(file, "utf8")).toBe("");
});
