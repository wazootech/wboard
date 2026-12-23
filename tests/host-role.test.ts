import { expect, test } from "bun:test";
import { sha256Hex } from "@/core/log/hash.ts";
import { PlanError } from "@/host/plan.ts";
import { fixerPrompt, writerPrompt } from "@/host/prompts.ts";
import { prepareRole, type PrepDeps } from "@/host/run-prep.ts";
import { roleInstructions } from "@/host/role-instructions.ts";
import { parseRun, type RunMessage } from "@/presence/run-wire.ts";

const BODY = "Write small commits.\n";
const FILE = `---\nworkerRole: implement\n---\n${BODY}`;
const COMMIT = "a".repeat(40);
const wanted = { role: "writer-a", commit: COMMIT, hash: sha256Hex(BODY) };
const place = {
  task: "acme/app#1",
  repo: "app",
  number: 1,
  repoDir: "/w/repos/app",
  worktree: "/w/wt",
  branch: "wboard-1",
};

const deps = (over: Partial<PrepDeps> = {}) =>
  ({
    exec: () => ({ code: 0, stderr: "" }),
    exists: () => true,
    show: () => FILE,
    findings: { load: () => "a finding" },
    assign: async () => undefined,
    log: () => {},
    ...over,
  }) as unknown as PrepDeps;

const message = (role: RunMessage["role"], extra: Partial<RunMessage> = {}): RunMessage => ({
  type: "run",
  id: "r1",
  task: place.task,
  harness: "claude",
  role,
  model: "m",
  budgetCents: 100,
  by: "ada",
  ...extra,
});

test("a writer's prompt has the checked instructions ahead of wboard's own", async () => {
  const prepared = await prepareRole(message({ kind: "writer" }, { instructions: wanted }), place, deps());
  expect(prepared.prompt.startsWith("The role's instructions")).toBe(true);
  expect(prepared.prompt.indexOf("Write small commits.")).toBeLessThan(prepared.prompt.indexOf("WBOARD: DONE"));
});

test("CRLF in the file does not change the hash", () => {
  expect(roleInstructions(wanted, place, deps({ show: () => FILE.replaceAll("\n", "\r\n") }))).toBe(BODY);
});

test("a missing file, an unknown commit and a different hash each fail before launch", () => {
  expect(() => roleInstructions(wanted, place, deps({ show: () => undefined }))).toThrow(PlanError);
  expect(() => roleInstructions(wanted, place, deps({ exec: () => ({ code: 1, stderr: "" }) }))).toThrow(PlanError);
  expect(() => roleInstructions({ ...wanted, hash: "0".repeat(64) }, place, deps())).toThrow(/differ/);
});

test("a fixer gets the instructions and a reviewer never does", async () => {
  const fixer = message(
    { kind: "fixer", pullRequest: "acme/app#2", round: 1, reviewerRun: "x" },
    { instructions: wanted },
  );
  expect((await prepareRole(fixer, place, deps())).prompt).toContain("Write small commits.");
  const shown: string[] = [];
  const reviewer = message(
    { kind: "reviewer", pullRequest: "acme/app#2", round: 1, maxRounds: 2 },
    { instructions: wanted },
  );
  // A reviewer fails on its own missing source here, but never reads the role's file first.
  await prepareRole(reviewer, place, deps({ show: (...args) => (shown.push(args[2]), FILE) })).catch(() => {});
  expect(shown).toEqual([]);
});

test("a message without a role gives the same prompt as before", async () => {
  const prepared = await prepareRole(message({ kind: "writer" }), place, deps());
  expect(prepared.prompt).toBe(writerPrompt(place.task, 100, place.worktree));
  const ask = { task: place.task, pullRequest: "acme/app#2", round: 1, budgetCents: 100 };
  const plain = (text: string) => text.replace(/FINDINGS-[0-9a-f-]+/g, "FINDINGS");
  expect(plain(fixerPrompt(ask, "f", "/w"))).toBe(plain(fixerPrompt(ask, "f", "/w", undefined)));
  const fixer = message({ kind: "fixer", pullRequest: "acme/app#2", round: 1, reviewerRun: "x" });
  expect((await prepareRole(fixer, place, deps())).prompt).not.toContain("The role's instructions");
});

test("the run message carries role fields only when well formed", () => {
  const base = {
    type: "run",
    id: "r",
    task: "a/b#1",
    harness: "c",
    role: { kind: "writer" },
    model: "m",
    budgetCents: 1,
    by: "u",
  };
  expect(parseRun(JSON.stringify(base))?.instructions).toBeUndefined();
  expect(parseRun(JSON.stringify({ ...base, instructions: wanted }))?.instructions).toEqual(wanted);
  expect(parseRun(JSON.stringify({ ...base, instructions: { ...wanted, commit: "main" } }))).toBeUndefined();
});

test("a fixer's checkout and pull run with hooks off (#396)", async () => {
  const ran: string[][] = [];
  const fixer = message({ kind: "fixer", pullRequest: "acme/app#2", round: 1, reviewerRun: "x", summary: "s" });
  const exec = (argv: string[]) => (ran.push(argv), { code: 0, stderr: "" });
  await prepareRole(fixer, place, deps({ exec, exists: () => false }));
  const changing = ran.filter((argv) => argv.includes("add") || argv.includes("pull"));
  expect(changing).toHaveLength(2);
  expect(changing.every((argv) => argv[2]?.startsWith("core.hooksPath="))).toBe(true);
});
