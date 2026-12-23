import { expect, test } from "bun:test";
import { runFacts } from "@/core/spend.ts";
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
  expect([record.billing, spend.billing]).toEqual(["unknown", "unknown"]);
  expect("ranModel" in record || "ranModel" in spend).toBe(false);
});

test("a status from an older host carries neither, and a malformed value is dropped", () => {
  const status = { type: "status", id: "hr_1", state: "ended" };
  expect(parseStatus(JSON.stringify(status))).toEqual(status as never);
  for (const bad of [{ billing: "subscription" }, { ranModel: "a model" }, { ranModel: "sk-ant-x" }, { ranModel: 7 }])
    expect(parseStatus(JSON.stringify({ ...status, ...bad }))).toEqual(status as never);
  expect(runFacts({ ...PROVED, cents: 5 })).toEqual(PROVED);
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
