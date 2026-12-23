import { expect, test } from "bun:test";
import { parseSpend, runFacts } from "@/core/spend.ts";
import { hostStart } from "@/hosted/host-start.ts";
import { parseStatus } from "@/presence/run-wire.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { claudeJson, hostWorld } from "./fixtures/host-world.ts";
import { NOW } from "./fixtures/event-draft.ts";
import { session, spent, world } from "./fixtures/run-world.ts";

const PROVED = { billing: "api_key", ranModel: "claude-opus-5-6[1m]" } as const;
const init = JSON.stringify({ type: "system", subtype: "init", apiKeySource: "apiKeyHelper" });
const result = JSON.stringify({
  ...(JSON.parse(claudeJson("WBOARD: BLOCKED x")) as object),
  modelUsage: { [PROVED.ranModel]: { outputTokens: 20 } },
});

/** recorded runs one writer on a host that prints `stdout`, syncs it, and returns its record and spend. */
async function recorded(stdout: string) {
  const host = hostWorld(
    () => "",
    {},
    undefined,
    () => ({ process: () => ({ done: Promise.resolve({ code: 0, stdout, stderr: "" }), kill: () => {} }) }),
  );
  await hostStart(host.starts, { login: "ada", machine: "box", harness: "claude-code" }, "acme/app#7");
  await host.settle();
  await syncOrg(host.deps);
  return { record: host.records()[0]!, spend: host.spend.at(-1)! };
}

test("what a host run proved reaches its record and its spend, a blocked one too", async () => {
  const { record, spend } = await recorded(`[${init},${result}]`);
  expect(record).toMatchObject({ ...PROVED, state: "failed" });
  expect(spend).toMatchObject(PROVED);
  expect(record.model).not.toBe(PROVED.ranModel);
});

test("a run that proves neither is unknown and has no model that ran", async () => {
  const { record, spend } = await recorded(claudeJson("WBOARD: BLOCKED x"));
  for (const key of ["billing", "ranModel"]) expect(key in record || key in spend).toBe(false);
});

test("a status from an older host carries neither, and a malformed value is dropped", () => {
  const status = { type: "status", id: "hr_1", state: "ended" };
  expect(parseStatus(JSON.stringify(status))).toEqual(status as never);
  expect(runFacts({ ...PROVED, cents: 5 })).toEqual(PROVED);
});

test("billing is kept only when it is proved", () => {
  expect(runFacts({ billing: "api_key" })).toEqual({ billing: "api_key" });
  for (const billing of ["unknown", "subscription", "", 1]) expect(runFacts({ billing })).toEqual({});
});

test("a model that ran is kept when either agent's family is known", () => {
  const names = ["claude-opus-5-6[1m]", "claude-sonnet-4-5-20250929", "claude-3-5-haiku-20241022", "claude-fable-5-2"];
  for (const ranModel of [...names, "gpt-5.6-sol", "gpt-5.1-codex-mini", "gpt-4o-2024-11-20", "o4-mini"])
    expect(runFacts({ ranModel })).toEqual({ ranModel });
});

// Fake keys are built from parts, so the secret scan never sees a whole one.
const NOT_MODELS = {
  "an Anthropic key": ["sk", "ant", "x".repeat(20)].join("-"),
  "an OpenAI key": ["sk", "proj", "x".repeat(20)].join("-"),
  "a GitHub token": ["ghp", "x".repeat(36)].join("_"),
  "a GitLab token": ["glpat", "x".repeat(20)].join("-"),
  "an AWS key": ["AKIA", "X".repeat(16)].join(""),
  "a Google key": ["AIza", "x".repeat(35)].join(""),
  "an email": ["ada", "example.com"].join("@"),
  "a file path": "/home/ada/.config/key",
  "a Windows path": "C:/Users/ada/key.txt",
  prose: "the-build-passed-on-the-second-try",
  "a Bedrock ARN": ["arn", "aws", "bedrock", "us-east-1", "0".repeat(12), "inference-profile/claude-opus-5-6"].join(
    ":",
  ),
  "a known family with more after it": "claude-opus-5-6-ada",
  "a name over the length cap": `gpt-5${"-mini".repeat(20)}`,
  "a number": 7,
};

test("a status drops anything that is not a known model name", () => {
  const status = { type: "status", id: "hr_1", state: "ended" };
  for (const [what, ranModel] of Object.entries(NOT_MODELS))
    expect([what, parseStatus(JSON.stringify({ ...status, ranModel }))]).toEqual([what, status as never]);
});

test("a stored spend keeps what was proved and drops the rest", () => {
  expect(parseSpend(spent(PROVED))).toMatchObject(PROVED);
  const bad = parseSpend({ ...spent(), billing: "unknown", ranModel: NOT_MODELS["an AWS key"] })!;
  expect("billing" in bad || "ranModel" in bad).toBe(false);
});

test("the log holds the two keys only for a run that proved them", () => {
  const { sessions, spend, log } = world();
  sessions.add(session({ state: "running", nativeId: "sesn_1" }));
  spend.record(spent({ endedAt: NOW, ...PROVED }));
  spend.record(spent({ session: "sesn_2", endedAt: NOW }));
  const details = log
    .range(0, 100)
    .filter((event) => event.kind === "spend_recorded")
    .map((event) => event.detail);
  const before = { cents: 42, payer: "org", model: "model-a", input_tokens: 10, output_tokens: 20 };
  expect(details).toEqual([{ ...before, billing: "api_key", ran_model: PROVED.ranModel }, before]);
});
