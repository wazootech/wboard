import { expect, test } from "bun:test";
import { DISK_FULL, GIT_FAILED, IN_THE_WAY, NO_CHECKOUT, NO_PROGRAM, NOT_STARTED } from "@/core/scm/host-failures.ts";
import { ProgramNotFound } from "@/core/proc/spawn.ts";
import { Said } from "@/core/scm/transient.ts";
import { failureSaid } from "@/host/failures.ts";
import { ensureWorktree } from "@/host/launch.ts";
import { PlanError, placeTask } from "@/host/plan.ts";
import { handleRun, type RunDeps } from "@/host/run.ts";
import { REASON_MAX, type RunMessage } from "@/presence/run-wire.ts";

const PATH = "C:/Users/ada/code/app";

/** told is what the server is told of the error `failing` throws, and what the host's log keeps. */
function told(failing: () => unknown): [string, string] {
  const log: string[] = [];
  try {
    failing();
  } catch (error) {
    return [failureSaid("hr_1", error, (line) => log.push(line)), log.join("\n")];
  }
  throw new Error("nothing failed");
}

const fail = (error: unknown) => () => {
  throw error;
};
const place = { repoDir: PATH, worktree: `${PATH}-w`, branch: "wboard-7" };
const git = (stderr: string) => () =>
  ensureWorktree(
    place,
    () => ({ code: 1, stderr }),
    () => false,
  );
const host = { root: PATH, harnesses: {} };

test.each<[string, () => unknown, string]>([
  ["no clone", () => placeTask({ org: "acme", host }, "acme/app#7", () => false), NO_CHECKOUT],
  ["a git failure", git(`fatal: unable to access ${PATH}`), GIT_FAILED],
  ["a full disk, as git says it", git(`error: ${PATH}: No space left on device`), DISK_FULL],
  ["a full disk, as the system says it", fail(Object.assign(new Error(PATH), { code: "ENOSPC" })), DISK_FULL],
  ["no such command", fail(new ProgramNotFound(`${PATH}/claude: command not found`)), NO_PROGRAM],
  ["a folder in the way", fail(new PlanError(`${PATH} exists`, IN_THE_WAY)), IN_THE_WAY],
  ["any other error", fail(new Error(`EPERM: open ${PATH}`)), NOT_STARTED],
])("%s reaches the server as wboard's sentence, and the log keeps the detail", (_name, failing, sentence) => {
  const [said, log] = told(failing);
  expect(said).toBe(sentence);
  expect(said.length).toBeLessThanOrEqual(REASON_MAX);
  // A Windows path is joined with backslashes.
  expect(log.replaceAll("\\", "/")).toContain(PATH);
});

test("wboard's own refusals are told as they are, and the log hides a credential", () => {
  expect(told(fail(new PlanError("the pull request moved")))[0]).toBe("the pull request moved");
  expect(told(fail(new Said("GitHub returned HTTP 404")))[0]).toBe("GitHub returned HTTP 404");
  const secret = "s3cr".repeat(3);
  expect(told(fail(new Error(`https://ada:${secret}@github.com failed`)))[1]).not.toContain(secret);
});

test("a run that fails before its agent starts reports the sentence, not the path", async () => {
  const log: string[] = [];
  const message = { type: "run", id: "hr_1", task: "acme/app#7", harness: "claude-code", role: { kind: "writer" } };
  const deps = {
    config: { org: "acme", host: { root: PATH, harnesses: {}, runs: { "claude-code": ["claude"] } } },
    login: "ada",
    exists: () => false,
    report: () => {},
    log: (line: string) => log.push(line),
  } as unknown as RunDeps;
  const status = await handleRun({ ...message, by: "ada", model: "m", budgetCents: 1 } as RunMessage, deps);
  expect(status).toMatchObject({ failed: true, reason: NO_CHECKOUT });
  expect(log.join("\n")).toContain("no checkout of app at");
});
