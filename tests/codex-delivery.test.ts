import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { parseConfig } from "@/config/parse.ts";
import type { ReviewSource } from "@/core/scm/review-source.ts";
import { TOKEN_NAMES, WITHHELD } from "@/host/withheld.ts";
import { execSync } from "@/host/launch.ts";
import { withoutCredentials } from "@/host/no-credentials.ts";
import { handleRun, type RunDeps } from "@/host/run.ts";
import { deliveryWorld, PULLS } from "./fixtures/delivery-world.ts";

// Real git, many times, which is slow on Windows. Codex itself is never started: its program is a fake.
setDefaultTimeout(120_000);

let world: ReturnType<typeof deliveryWorld>;
beforeEach(() => void (world = deliveryWorld()));
afterEach(() => world.remove());

const line = (event: unknown) => JSON.stringify(event);
const said = [
  line({ type: "thread.started", thread_id: "s-1" }),
  line({
    type: "item.completed",
    item: { type: "agent_message", text: "WBOARD: DELIVER\nTITLE: Fix it\nWhy." },
  }),
  line({ type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 5 } }),
].join("\n");

test("a Codex writer runs without the GitHub sign-in, and the host delivers its work", async () => {
  let ran: { argv: string[]; env: Record<string, string>; input: string } | undefined;
  const deps: RunDeps = {
    config: parseConfig({
      org: "acme",
      sources: [{ search: "x" }],
      server: "http://p",
      host: { root: world.root, harnesses: { any: ["any"] }, runs: { codex: ["codex", "exec", "{prompt}"] } },
    }),
    login: "ada",
    exec: execSync,
    exists: () => true,
    source: {
      directory: { resolve: async () => ({ repo: "repo_1" }), locatorOf: () => "acme/app" },
      reader: { readWorkItemText: async () => ({ title: "The bug", body: "Fix a.txt." }) },
    } as unknown as ReviewSource,
    changes: world.changes,
    findings: { save: () => {}, load: () => undefined },
    isolate: withoutCredentials,
    checkout: () => {
      throw new Error("no reviewer here");
    },
    assign: async () => undefined,
    log: () => {},
    process: (argv, _cwd, env, input) => {
      ran = { argv, env, input: input ?? "" };
      world.write("a.txt", "two\n");
      return { done: Promise.resolve({ code: 0, stdout: said, stderr: "" }), kill: () => {} };
    },
    running: new Map(),
    report: () => {},
  };
  const run = { type: "run", id: "hr_1", task: "acme/app#7", harness: "codex", by: "ada" } as const;
  const status = await handleRun({ ...run, role: { kind: "writer" }, model: "gpt-6-luna", budgetCents: 500 }, deps);
  expect(ran?.argv.slice(0, 3)).toEqual(["codex", "exec", "--json"]);
  expect(ran?.input).toContain("Fix a.txt.");
  expect(ran?.input).toContain("WBOARD: DELIVER");
  for (const name of TOKEN_NAMES) expect(ran?.env[name]).toBe(WITHHELD);
  expect(ran?.env.GIT_CONFIG_NOSYSTEM).toBe("1");
  // The host's git settings reach Codex's commands too, not only Codex.
  const set = ran?.argv.find((part) => part.startsWith("shell_environment_policy.set="));
  expect(set).toContain(`GIT_CONFIG_COUNT=${JSON.stringify(ran?.env.GIT_CONFIG_COUNT)}`);
  expect(set).toContain('GIT_CONFIG_KEY_0="credential.helper"');
  expect(status).toMatchObject({ reason: "end_turn", report: { kind: "done", detail: `${PULLS}/9` } });
  expect(status).toMatchObject({ usage: { inputTokens: 60, outputTokens: 5 } });
  expect(world.pushed()).not.toBe("");
});
