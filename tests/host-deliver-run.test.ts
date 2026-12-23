import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { claudeCode } from "@/agent/claude-code.ts";
import { parseConfig } from "@/config/parse.ts";
import { LEFT_BEHIND, NOT_OWN_WORKTREE, NOT_STARTED, WRONG_PULL } from "@/core/scm/host-failures.ts";
import type { ReviewSource } from "@/core/scm/review-source.ts";
import type { RunResult } from "@/host/headless.ts";
import { execSync } from "@/host/launch.ts";
import { withoutCredentials, WITHHELD } from "@/host/no-credentials.ts";
import { handleRun, type RunDeps, stopRun } from "@/host/run.ts";
import { fixerPrompt, TOOL_HINT, writerPrompt } from "@/host/prompts.ts";
import type { HostStatus, RunMessage } from "@/presence/run-wire.ts";
import { deliveryWorld, PULLS } from "./fixtures/delivery-world.ts";
import { claudeJson } from "./fixtures/host-world.ts";
import { git } from "./fixtures/reviewer-repo.ts";

// Each test starts real git many times, which is slow on Windows.
setDefaultTimeout(120_000);

let world: ReturnType<typeof deliveryWorld>;
// Claude Code delivers its own work; here its output format stands for an agent that only edits files.
beforeEach(() => {
  world = deliveryWorld();
  claudeCode.capabilities.delivers = false;
});
afterEach(() => {
  claudeCode.capabilities.delivers = true;
  world.remove();
});

const DELIVER = "WBOARD: DELIVER\nTITLE: Fix it\nWhy.";
const issue = { title: "The bug", body: "Fix a.txt, @ada." };

interface Said {
  text?: string;
  result?: Partial<RunResult>;
  onReport?: (status: HostStatus, deps: RunDeps) => void;
  role?: RunMessage["role"];
  without?: "changes";
}

/** run runs the real handleRun with an agent that edits a.txt and ends with `text`. */
async function run({ text = DELIVER, result = {}, onReport, role = { kind: "writer" }, without }: Said = {}) {
  const prompts: string[] = [];
  const envs: Record<string, string>[] = [];
  const logs: string[] = [];
  const deps: RunDeps = {
    config: parseConfig({
      org: "acme",
      sources: [{ search: "x" }],
      server: "http://p",
      host: { root: world.root, harnesses: { any: ["any"] }, runs: { "claude-code": ["claude", "-p"] } },
    }),
    login: "ada",
    exec: execSync,
    exists: () => true,
    source: {
      directory: { resolve: async () => ({ repo: "repo_1" }), locatorOf: () => "acme/app" },
      reader: { readWorkItemText: async () => issue },
    } as unknown as ReviewSource,
    ...(without !== "changes" && { changes: world.changes }),
    findings: { save: () => {}, load: () => "BLOCKING: a.txt" },
    isolate: withoutCredentials,
    checkout: () => {
      throw new Error("no reviewer here");
    },
    assign: async () => undefined,
    log: (line) => void logs.push(line),
    process: (_argv, _cwd, env, input) => {
      prompts.push(input ?? "");
      envs.push(env);
      world.write("a.txt", "two\n");
      const done = Promise.resolve({ code: 0, stdout: claudeJson(text), stderr: "", ...result });
      return { done, kill: () => {} };
    },
    running: new Map(),
    report: (status) => onReport?.(status, deps),
  };
  const message: RunMessage = {
    type: "run",
    id: "hr_1",
    task: "acme/app#7",
    harness: "claude-code",
    role,
    model: "m",
    budgetCents: 500,
    by: "ada",
  };
  return { status: await handleRun(message, deps), prompts, envs, logs, deps };
}

describe("a run of an agent that only edits files (#399)", () => {
  test("gets the issue, is delivered by the host, and reports done with the pull request", async () => {
    const { status, prompts, deps } = await run();
    expect(status).toMatchObject({ state: "ended", reason: "end_turn" });
    expect(status).toMatchObject({ report: { kind: "done", detail: `${PULLS}/9` }, usage: { inputTokens: 100 } });
    expect(world.pushed()).not.toBe("");
    expect(prompts[0]).toContain(JSON.stringify(issue.title));
    expect(prompts[0]).toContain(issue.body);
    expect(prompts[0]).toContain("WBOARD: DELIVER");
    expect(prompts[0]).not.toContain(TOOL_HINT);
    expect(prompts[0]).not.toContain("Commit and push");
    expect(deps.running.size).toBe(0);
  });

  test("runs without the person's GitHub credentials, and the host pushes with its own settings", async () => {
    // What an earlier run wrote into the empty settings file is gone, and the delivery never reads it.
    const planted = join(world.repoDir, ".git", "wboard", "no-credentials", "gitconfig");
    mkdirSync(dirname(planted), { recursive: true });
    writeFileSync(planted, '[url "nowhere/"]\n\tinsteadOf = /\n');
    const { status, envs } = await run();
    expect(envs[0]).toMatchObject({ GH_TOKEN: WITHHELD, GITHUB_TOKEN: WITHHELD, GIT_CONFIG_NOSYSTEM: "1" });
    expect(envs[0]?.GIT_CONFIG_GLOBAL).toBe(planted);
    expect(readFileSync(planted, "utf8")).toBe("");
    expect(status).toMatchObject({ report: { kind: "done" } });
    expect(git(world.origin, "log", "-1", "--format=%an", "wboard-7")).toBe("ada");
  });

  test("a fixer runs without them too, and the checkout's shared settings give it none", async () => {
    // The worktree reads these from the main checkout's `.git/config`.
    git(world.repoDir, "config", "credential.helper", "!f() { echo username=u; echo password=from-helper; }; f");
    git(world.repoDir, "config", "http.https://wboard.invalid/.extraheader", "x-a: one");
    world.links.push({ id: "9", url: `${PULLS}/9`, open: true, head: "x" });
    const role = { kind: "fixer", pullRequest: `${PULLS}/9`, round: 1, reviewerRun: "hr_0" } as const;
    const { envs } = await run({ role });
    expect(envs[0]).toMatchObject({ GH_TOKEN: WITHHELD, GITHUB_TOKEN: WITHHELD });
    const env = { ...process.env, ...envs[0] };
    const ask = (args: string[], input = "") =>
      spawnSync("git", ["-C", world.place.worktree, ...args], { env, input, encoding: "utf8" }).stdout;
    expect(ask(["credential", "fill"], "url=https://wboard.invalid/a\n\n")).not.toContain("from-helper");
    expect(ask(["config", "--get-urlmatch", "http.extraheader", "https://wboard.invalid/a"]).trim()).toBe("");
  });

  test("a fixer is delivered to its pull request", async () => {
    world.links.push({ id: "9", url: `${PULLS}/9`, open: true, head: "x" });
    const role = { kind: "fixer", pullRequest: `${PULLS}/9`, round: 1, reviewerRun: "hr_0" } as const;
    const { status, prompts } = await run({ role });
    expect(status).toMatchObject({ report: { kind: "done", detail: `${PULLS}/9` } });
    expect(prompts[0]).toContain("BLOCKING: a.txt");
    expect(prompts[0]).not.toContain("Push your commits");
    expect(world.opened).toEqual([]);
  });

  test("its own done report is not believed, and a blocked one is kept", async () => {
    const claimed = await run({ text: `WBOARD: DONE ${PULLS}/1` });
    expect(claimed.status).toMatchObject({ reason: "end_turn" });
    expect("report" in claimed.status && claimed.status.report).toBeFalsy();
    const blocked = await run({ text: "WBOARD: BLOCKED a key" });
    expect(blocked.status).toMatchObject({ report: { kind: "blocked", detail: "a key" } });
    expect(world.pushed()).toBe("");
  });

  test("a run that did not end well delivers nothing", async () => {
    expect((await run({ result: { code: 1 } })).status).toMatchObject({ failed: true });
    expect((await run({ result: { heldOpen: true } })).status).toMatchObject({ failed: true, reason: LEFT_BEHIND });
    expect(world.pushed()).toBe("");
  });

  // Each alone, with an exit code of 0 and a final message that asks for delivery.
  test.each([{ failed: true }, { spoiled: true }])("output read as %o delivers nothing", async (read) => {
    const { readResult } = claudeCode;
    claudeCode.readResult = () => ({ text: DELIVER, ...read });
    try {
      expect((await run()).status).toMatchObject({ failed: true });
      expect(world.pushed()).toBe("");
    } finally {
      claudeCode.readResult = readResult;
    }
  });

  test("a fixer is held to the pull request its run names", async () => {
    world.links.push({ id: "9", url: `${PULLS}/9`, open: true, head: "x" });
    const role = { kind: "fixer", pullRequest: `${PULLS}/3`, round: 1, reviewerRun: "hr_0" } as const;
    expect((await run({ role })).status).toMatchObject({ failed: true, reason: WRONG_PULL });
    expect(world.pushed()).toBe("");
  });

  test("a host with nothing to open pull requests with says so, and does not try", async () => {
    let reports = 0;
    const { status, logs } = await run({ without: "changes", onReport: () => void reports++ });
    expect(status).toMatchObject({ failed: true, reason: NOT_STARTED });
    // The one report is the agent's own: no delivery began, so none failed.
    expect(reports).toBe(1);
    expect(logs.filter((line) => line.includes("failed:"))).toEqual([]);
    expect(world.pushed()).toBe("");
  });

  test("a stop from the board during delivery leaves it undone", async () => {
    let reports = 0;
    const onReport = (_: HostStatus, deps: RunDeps) => {
      // The second report is the delivery's own: the first says the agent runs.
      if (++reports === 2) stopRun("hr_1", deps.running, deps.stopped);
    };
    const { status } = await run({ onReport });
    expect(status).toMatchObject({ failed: true, reason: "stopped" });
    expect(world.pushed()).toBe("");
  });

  test("no git runs in a worktree that is no longer wboard's", async () => {
    const dotGit = join(world.place.worktree, ".git");
    rmSync(dotGit);
    writeFileSync(dotGit, "gitdir: elsewhere\n");
    const { status, prompts } = await run();
    expect(status).toMatchObject({ failed: true, reason: NOT_OWN_WORKTREE });
    expect(prompts).toEqual([]);
  });
});

test("an agent that delivers its own work is left to it, with the environment it had", async () => {
  claudeCode.capabilities.delivers = true;
  const { status, envs } = await run();
  expect(envs).toEqual([{ WBOARD_RUN: "hr_1", WBOARD_ROLE: "writer" }]);
  expect(status).toMatchObject({ reason: "end_turn" });
  expect(world.pushed()).toBe("");
});

test("an agent that only edits files is told the same goal, without the delivery", () => {
  const ask = { task: "acme/app#7", pullRequest: `${PULLS}/9`, round: 1, budgetCents: 500 };
  for (const prompt of [
    writerPrompt(ask.task, 500, "/w", "Be brief.", issue),
    fixerPrompt(ask, "f", "/w", "Be brief.", issue),
  ]) {
    expect(prompt).toContain("Be brief.");
    expect(prompt).toContain("Do not\ncommit, push or call `gh`");
    expect(prompt).toContain("/w");
    expect(prompt).not.toContain("GH_TOKEN");
    expect(prompt).not.toContain("WBOARD: DONE");
  }
});
