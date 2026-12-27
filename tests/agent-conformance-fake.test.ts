import { expect, test } from "bun:test";
import type { AgentAdapter, AgentCommand, AgentResult, AgentUsage } from "@/agent/contract.ts";
import { reasonLine } from "@/agent/reason.ts";
import { templateStart } from "@/agent/start.ts";
import {
  AGENT_CHECKS,
  agentProblems,
  type AgentSamples,
  type AgentSubject,
  EARLIER_REPORT,
} from "./fixtures/agent-conformance.ts";

/** A made-up program whose adapter keeps every promise, to break one at a time: the tests must notice each. */

type Event = { type: string; text?: string; in?: number; cents?: number; id?: string };
const stream = (...events: Event[]) => events.map((event) => JSON.stringify(event)).join("\n");

function events(stdout: string): Event[] | undefined {
  try {
    return stdout
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) ?? {}) as Event);
  } catch {
    return undefined;
  }
}

function readResult(stdout: string): AgentResult {
  const all = events(stdout);
  if (!all?.some((e) => e.type === "start")) {
    const structured = stdout.includes('"type":"start"');
    return structured ? { text: "", spoiled: true } : { text: stdout };
  }
  const last = all.at(-1)!;
  if (last.type === "fail") {
    const reason = reasonLine("", last.text ?? "");
    return { text: "", failed: true, ...(reason && { reason }) };
  }
  if (last.type !== "end") return { text: "", spoiled: true };
  const usage: AgentUsage = { inputTokens: last.in!, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const listCents = last.cents;
  return { text: last.text!, usage, sessionId: all[0]!.id!, ...(listCents !== undefined && { listCents }) };
}

function progress(stdout: string): "started" | "finished" | undefined {
  const all = events(stdout);
  const last = all?.at(-1)?.type;
  if (last === "end" || last === "fail") return "finished";
  return all && all.length > 1 ? "started" : undefined;
}

const fake: AgentAdapter = {
  progress,
  id: "fake",
  agent: "fake",
  model: "fake-1",
  capabilities: { reportsUsage: true, reportsCost: true, runsRoles: true, delivers: true },
  presence: {
    ownsClient: (name) => name.startsWith("fake"),
    sentHook: (payload) => payload.fake === true,
    sessionUrl: (env) => env.FAKE_SESSION && `https://claude.ai/code/${env.FAKE_SESSION}`,
    sessionEnv: ["FAKE_SESSION"],
  },
  startRun: templateStart,
  readResult,
  billing: ({ command, stdout }) => (command[0] === "fake" && stdout === "key" ? "api_key" : "unknown"),
};

const start = { type: "start", id: "s1" };
const end = { type: "end", text: "done", in: 7, cents: 3 };
const good = stream(start, end);
const usage = { inputTokens: 7, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
const reads = { text: "done", usage, sessionId: "s1" };

const SAMPLES: AgentSamples = {
  command: ["fake", "--model", "{model}", "{cwd}", "{task}"],
  good: { stdout: good, reads: { ...reads, listCents: 3 } },
  unpriced: { stdout: stream(start, { ...end, cents: undefined }), reads },
  warned: { stdout: stream(start, { type: "warn", text: "slow" }, end), reads: { ...reads, listCents: 3 } },
  failed: [(said) => stream(start, { type: "say", text: EARLIER_REPORT }, { type: "fail", text: said })],
  cutOff: good.slice(0, -5),
  noEnd: stream(start),
  launched: stream(start),
  spoiled: [`${good}\nstill serving`],
  clients: ["fake-mcp"],
  hooks: { own: [{ fake: true }], other: [{ hook_event_name: "Stop" }] },
  linked: { FAKE_SESSION: "session_01Fake" },
  paid: [{ stdout: "key", billing: "api_key" }],
};

/** reading changes what the fake reads, as a broken adapter would. */
const reading = (change: (result: AgentResult, stdout: string) => object): Partial<AgentAdapter> => ({
  readResult: (stdout) => ({ ...readResult(stdout), ...change(readResult(stdout), stdout) }),
});
const starting = (change: (command: AgentCommand) => object): Partial<AgentAdapter> => ({
  startRun: (run) => ({ ...templateStart(run), ...change(templateStart(run)) }),
});
const presence = (change: object): Partial<AgentAdapter> => ({ presence: { ...fake.presence, ...change } });
const spoiledAs = (when: (stdout: string) => boolean) =>
  reading((_, stdout) => (when(stdout) ? { text: "done", spoiled: undefined } : {}));
const rawReason = (make: (said: string) => string) =>
  reading((result, stdout) => (result.failed ? { reason: make(events(stdout)!.at(-1)!.text!) } : {}));

/** BROKEN is, for each check, an adapter or samples that break its promise. */
const BROKEN: Record<keyof typeof AGENT_CHECKS, Partial<AgentAdapter> | { samples: Partial<AgentSamples> }> = {
  "it has a harness name and a board name presence takes": { agent: " " },
  "it brings samples for what it claims": { samples: { cutOff: undefined } },
  "every role starts the person's command, filled in": starting(({ argv }) => ({ argv: argv.slice(0, -1) })),
  "without {prompt} the prompt goes on stdin, not the command line": starting(({ argv, input }) => ({
    argv: [...argv, input ?? ""],
  })),
  "a command with {prompt} still gets the prompt": {
    startRun: (run) => templateStart({ ...run, prompt: run.command.includes("{prompt}") ? "" : run.prompt }),
  },
  "a run's environment leaves wboard's variables to the host": starting(() => ({ env: { WBOARD_TASK: "x" } })),
  "a good run reads as its final message and what it reported": reading((r) =>
    r.usage ? { usage: { ...r.usage, activeSeconds: undefined } } : {},
  ),
  "a warning on the way is not a failure": reading((_, out) => (out.includes('"warn"') ? { failed: true } : {})),
  "a run without a price is given none": reading((r) => (r.usage ? { listCents: r.listCents ?? 0 } : {})),
  "counts and cents are whole and never negative, and counts hold no price": {
    samples: { good: { stdout: stream(start, { ...end, in: -1 }), reads: { ...reads, listCents: 3 } } },
  },
  "a failed run says so, in the program's words": reading(() => ({ failed: false })),
  "a failed run gives no report from before the error": reading((r) => (r.failed ? { text: EARLIER_REPORT } : {})),
  "a reason is one line, with no control characters": rawReason((said) => said.replace(/Zq7|key/g, "")),
  "no secret reaches a reason": rawReason((said) => reasonLine("", "x")! + said.replace(/\p{Cc}|\u2028/gu, "")),
  "cut-off output is spoiled": spoiledAs((out) => out === SAMPLES.cutOff),
  "output without its last event is spoiled": spoiledAs((out) => out === SAMPLES.noEnd),
  "mixed or forged output is spoiled": spoiledAs((out) => out.endsWith("still serving")),
  "reading never throws, whatever was printed": {
    readResult: (stdout) => {
      if (stdout === "null") throw new TypeError("null has no fields");
      return readResult(stdout);
    },
  },
  "its progress calls a run that ended, well or not, finished": { progress: () => undefined },
  "its progress does not take a launch for work": {
    progress: (out) => (out.includes("start") ? "started" : progress(out)),
  },
  "its progress takes nothing cut short, or printed past the end, for finished": {
    progress: (out) => (out.includes('"end"') ? "finished" : progress(out)),
  },
  "a run that printed nothing has an unknown payer": { billing: () => "api_key" },
  "who pays follows the run's output": { billing: () => "unknown" },
  "another command's payer is unknown": { billing: ({ stdout }) => (stdout === "key" ? "api_key" : "unknown") },
  "it owns its client's name and no other": presence({ ownsClient: () => true }),
  "it knows its own hooks from another's": presence({ sentHook: () => true }),
  "a session link is one the board takes, and needs its session variables": presence({ sessionEnv: [] }),
};

const subject: AgentSubject = { adapter: fake, ...SAMPLES };

test("the unbroken fake passes every check", () => {
  expect(agentProblems(subject)).toEqual([]);
});

test("every check has an adapter that breaks it", () => {
  expect(Object.keys(BROKEN).sort()).toEqual(Object.keys(AGENT_CHECKS).sort());
});

test("the tests notice a prompt lost for one role only", () => {
  const startRun: AgentAdapter["startRun"] = (run) =>
    templateStart(run.role === "fixer" ? { ...run, prompt: "" } : run);
  expect(agentProblems({ ...subject, adapter: { ...fake, startRun } })).toEqual([
    "without {prompt} the prompt goes on stdin, not the command line",
    "a command with {prompt} still gets the prompt",
  ]);
});

for (const [check, broken] of Object.entries(BROKEN)) {
  test(`the tests notice: ${check}`, () => {
    const { samples, ...adapter } = broken as Partial<AgentAdapter> & { samples?: Partial<AgentSamples> };
    expect(agentProblems({ ...subject, adapter: { ...fake, ...adapter }, ...samples })).toContain(check);
  });
}
