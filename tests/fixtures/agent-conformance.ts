import { expect } from "bun:test";
import { readReport } from "@/backend/goal.ts";
import type { AgentAdapter, AgentResult, AgentStart, HookPayload } from "@/agent/contract.ts";
import { holdBody } from "@/core/hold.ts";
import type { Billing } from "@/core/spend.ts";

/**
 * What every agent adapter must do, whichever program it runs (#396, #110). Call `agentProblems` with an adapter and
 * samples of its program's output. A check promises only what `src/agent/contract.ts` does and wboard relies on.
 */

/** AgentReading is what a good run's output says. A field left out is one the program did not report. */
export type AgentReading = Pick<AgentResult, "text" | "usage" | "listCents" | "model" | "sessionId">;

/** AgentSample is one run's stdout and what reading it must give. */
export interface AgentSample {
  stdout: string;
  reads: AgentReading;
}

/** AgentSamples is a program's output and hooks, as an adapter's tests collect them. */
export interface AgentSamples {
  /** command is a `host.runs` entry with `{model}`, `{cwd}`, and `{task}`, and no `{prompt}`. */
  command: string[];
  /** good is a finished run, with a list price when the adapter reports cost. */
  good: AgentSample;
  /** unpriced is a finished run with counts and no price. */
  unpriced?: AgentSample;
  /** warned is a finished run that printed a warning, or a step that failed, on the way. */
  warned?: AgentSample;
  /**
   * failed builds the output of each way a run ends in an error, with `said` as the program's message. Where the format
   * can, the run prints `EARLIER_REPORT` as a message before it fails.
   */
  failed?: ((said: string) => string)[];
  /** cutOff is structured output that stops mid-way. */
  cutOff?: string;
  /**
   * noEnd is output whose lines or items all parse, without the event that ends a run. Give it when the program prints
   * events. It is optional: Claude Code's adapter does not notice it yet.
   */
  noEnd?: string;
  /** spoiled is mixed or forged output: other text around the events, or events after the last. */
  spoiled?: string[];
  /** launched is output with only the events that say a run was launched, given when the adapter has `progress`. */
  launched?: string;
  /** paid is what runs of `command` printed and who pays for each, given whenever the adapter can tell. */
  paid?: { stdout: string; billing: Billing }[];
  /** clients are the names its MCP client gives. */
  clients?: string[];
  /** hooks are payloads its own hooks send, and another program's. */
  hooks?: { own: HookPayload[]; other: HookPayload[] };
  /** linked is the environment of a session that has a link to watch it at. */
  linked?: Record<string, string>;
}

/** AgentSubject is an adapter with its samples. */
export interface AgentSubject extends AgentSamples {
  adapter: AgentAdapter;
}

/** EARLIER_REPORT is a done report a run printed before it failed, which must not be read as its outcome. */
export const EARLIER_REPORT = "WBOARD: DONE https://github.com/acme/app/pull/9";

const ROLES = ["writer", "reviewer", "fixer"] as const;
const PROMPT = "Review this change.\nReport what you find.";
const FILLED = { model: "model-a", cwd: "/w/app", task: "acme/app#7" };

const started = ({ adapter }: AgentSubject, command: string[], role: AgentStart["role"] = "writer") =>
  adapter.startRun({ ...FILLED, command: [...command], role, prompt: PROMPT });

const read = ({ adapter }: AgentSubject, stdout: string) => adapter.readResult(stdout);

/** finished is each sample of a run that ended well. */
const finished = ({ good, unpriced, warned }: AgentSubject) => [good, unpriced, warned].flatMap((s) => s ?? []);

/** claims is true for an adapter that promises anything about its runs, so its output has a structure to get wrong. */
// `delivers` says what the host does with the work, not what the output holds.
const claims = ({ adapter: { capabilities } }: AgentSubject) =>
  capabilities.reportsUsage || capabilities.reportsCost || capabilities.runsRoles;

/** reads checks that a finished run reads as exactly its sample: no field more, none less, none set to undefined. */
function reads(subject: AgentSubject, { stdout, reads }: AgentSample): void {
  const { failed, spoiled, reason, ...said } = read(subject, stdout);
  expect({ failed: failed === true, spoiled: spoiled === true, reason }).toEqual({
    failed: false,
    spoiled: false,
    reason: undefined,
  });
  // The host spreads the counts over its own, so an undefined one would erase the duration it measured.
  expect(said).toStrictEqual(reads);
}

/** spoils checks that nothing is read out of output that cannot be trusted. */
function spoils(subject: AgentSubject, stdout: string): void {
  const { failed: _, ...rest } = read(subject, stdout);
  expect(rest).toEqual({ text: "", spoiled: true });
}

/** errors is how each failure shape of the sample reads when the program says `said`. */
const errors = (subject: AgentSubject, said: string) =>
  (subject.failed ?? []).map((failed) => read(subject, failed(said)));

const wholeCount = (value: unknown) => Number.isInteger(value) && (value as number) >= 0;

// Built from parts, so that no secret scan takes one for a real key. Each ends in the part that must not show.
const TAIL = "Zq7".repeat(12);
const SECRETS = [
  ["sk", "-ant-", TAIL],
  ["gh", "p_", TAIL],
  ["github", "_pat_", TAIL],
  ["Bear", "er ", TAIL],
  ["pass", "word=", TAIL],
  ["", "", TAIL],
].map((parts) => parts.join(""));

/** AGENT_CHECKS holds each promise by name. A check that needs something an adapter does not have passes. */
export const AGENT_CHECKS: Record<string, (subject: AgentSubject) => void> = {
  "it has a harness name and a board name presence takes": ({ adapter }) => {
    expect([adapter.id, adapter.agent].filter((name) => name.trim() === "")).toEqual([]);
    holdBody(FILLED.task, { harness: adapter.id, agent: adapter.agent, session: "s" }, "coding");
  },

  "it brings samples for what it claims": (subject) => {
    const { reportsUsage, reportsCost } = subject.adapter.capabilities;
    if (reportsUsage) expect(subject.good.reads.usage).toBeDefined();
    if (reportsCost) expect(subject.good.reads.listCents).toBeDefined();
    if (reportsCost) expect(subject.unpriced?.reads.usage).toBeDefined();
    if (!claims(subject)) return;
    const { failed, cutOff, spoiled } = subject;
    // Not toEqual on a list of the missing ones: it takes `[undefined]` for `[]`.
    expect([failed?.length, cutOff, spoiled?.length].every(Boolean)).toBe(true);
  },

  "every role starts the person's command, filled in": (subject) => {
    const command = [...subject.command];
    for (const role of ROLES) {
      const { argv } = started(subject, command, role);
      expect(argv[0]).toBe(command[0]!);
      // The person's arguments stay, in order; an adapter may add its own between them.
      let from = 0;
      for (const part of command) {
        const filled = Object.entries(FILLED).reduce((p, [name, v]) => p.replaceAll(`{${name}}`, v), part);
        const at = argv.indexOf(filled, from);
        expect(at >= 0 ? filled : argv).toBe(filled);
        from = at + 1;
      }
    }
    expect(subject.command).toEqual(command);
  },

  "without {prompt} the prompt goes on stdin, not the command line": (subject) => {
    for (const role of ROLES) {
      const { argv, input } = started(subject, subject.command, role);
      expect(input).toContain(PROMPT);
      expect(argv.join(" ")).not.toContain("Report what you find.");
    }
  },

  "a command with {prompt} still gets the prompt": (subject) => {
    for (const role of ROLES) {
      const { argv, input } = started(subject, [...subject.command, "{prompt}"], role);
      expect([...argv, input ?? ""].join("\n")).toContain(PROMPT);
    }
  },

  "a run's environment leaves wboard's variables to the host": (subject) => {
    const { env = {}, emptyFolders = [] } = started(subject, subject.command);
    const names = [...Object.keys(env), ...emptyFolders];
    expect(names.filter((name) => name.toUpperCase().startsWith("WBOARD_"))).toEqual([]);
    expect(emptyFolders.filter((name) => !/^[A-Za-z_]\w*$/.test(name))).toEqual([]);
  },

  "a good run reads as its final message and what it reported": (subject) => reads(subject, subject.good),

  "a warning on the way is not a failure": (subject) => {
    if (subject.warned) reads(subject, subject.warned);
  },

  "a run without a price is given none": (subject) => {
    if (!subject.unpriced) return;
    expect(subject.unpriced.reads.listCents).toBeUndefined();
    reads(subject, subject.unpriced);
  },

  "counts and cents are whole and never negative, and counts hold no price": (subject) => {
    for (const { stdout } of finished(subject)) {
      const { usage = {}, listCents = 0 } = read(subject, stdout);
      expect("cents" in usage).toBe(false);
      expect([...Object.values(usage), listCents].every(wholeCount)).toBe(true);
    }
  },

  "a failed run says so, in the program's words": (subject) => {
    for (const { failed, spoiled, reason } of errors(subject, "the model is not there")) {
      expect({ failed, spoiled: spoiled === true }).toEqual({ failed: true, spoiled: false });
      expect(reason).toContain("the model is not there");
    }
  },

  // The host reads a report out of a failed run's text too, and would call the run done.
  "a failed run gives no report from before the error": (subject) => {
    for (const { text } of errors(subject, "the model is not there")) expect(readReport(text)).toBeUndefined();
  },

  "a reason is one line, with no control characters": (subject) => {
    for (const { reason = "" } of errors(subject, "boom \u001b[31m\r\nsecond\u2028third"))
      expect(reason).not.toMatch(/[\p{Cc}\p{Cf}\u2028\u2029]/u);
  },

  "no secret reaches a reason": (subject) => {
    // The padding puts a secret across the place a long line is cut, where half of one could show.
    const said = [...SECRETS, ...SECRETS.map((secret) => `${"no ".repeat(60)}${secret}`)];
    for (const text of said)
      for (const { reason = "" } of errors(subject, `bad key ${text}`)) expect(reason).not.toContain("Zq7Z");
  },

  "cut-off output is spoiled": (subject) => {
    if (subject.cutOff !== undefined) spoils(subject, subject.cutOff);
  },

  "output without its last event is spoiled": (subject) => {
    if (subject.noEnd !== undefined) spoils(subject, subject.noEnd);
  },

  "mixed or forged output is spoiled": (subject) => {
    for (const stdout of subject.spoiled ?? []) spoils(subject, stdout);
  },

  "reading never throws, whatever was printed": (subject) => {
    for (const stdout of ["", "\n", "null", "[]", "[null]", "{}", '{"type":', "plain words"])
      expect(typeof read(subject, stdout).text).toBe("string");
  },

  "its progress calls a run that ended, well or not, finished": (subject) => {
    const { progress } = subject.adapter;
    if (!progress) return;
    const ended = finished(subject).map(({ stdout }) => stdout);
    for (const stdout of [...ended, ...(subject.failed ?? []).map((failed) => failed("no"))])
      expect(progress(stdout)).toBe("finished");
  },

  "its progress does not take a launch for work": (subject) => {
    const { progress } = subject.adapter;
    if (!progress) return;
    expect(subject.launched).toBeTruthy();
    for (const stdout of ["", "\n", subject.launched!]) expect(progress(stdout)).toBeUndefined();
  },

  "its progress takes nothing cut short, or printed past the end, for finished": (subject) => {
    const { progress } = subject.adapter;
    if (!progress) return;
    const after = `${subject.good.stdout.trimEnd()}\nstill serving\n`;
    for (const stdout of [after, subject.cutOff ?? ""]) expect(progress(stdout)).not.toBe("finished");
  },

  "a run that printed nothing has an unknown payer": ({ adapter, command }) => {
    expect(adapter.billing({ command, stdout: "" })).toBe("unknown");
  },

  "who pays follows the run's output": ({ adapter, command, paid = [] }) => {
    for (const { billing, stdout } of paid) expect(adapter.billing({ command, stdout })).toBe(billing);
  },

  // A wrapper may print what it likes.
  "another command's payer is unknown": ({ adapter, paid = [] }) => {
    for (const { stdout } of paid) expect(adapter.billing({ command: ["a-wrapper"], stdout })).toBe("unknown");
  },

  "it owns its client's name and no other": ({ adapter, clients = [] }) => {
    const owns = adapter.presence.ownsClient;
    if (!owns) return;
    expect(clients.length).toBeGreaterThan(0);
    // wboard asks with the name in lower case.
    expect(clients.filter((name) => !owns(name.toLowerCase()))).toEqual([]);
    expect(["mcp-inspector", "unknown", ""].filter((name) => owns(name))).toEqual([]);
  },

  "it knows its own hooks from another's": ({ adapter, hooks }) => {
    const sent = adapter.presence.sentHook;
    if (!sent) return;
    expect([hooks?.own.length, hooks?.other.length].every(Boolean)).toBe(true);
    expect(hooks!.own.filter((payload) => !sent(payload))).toEqual([]);
    expect(hooks!.other.filter((payload) => sent(payload))).toEqual([]);
  },

  "a session link is one the board takes, and needs its session variables": ({ adapter, linked }) => {
    const { sessionUrl, sessionEnv = [] } = adapter.presence;
    if (!sessionUrl) return;
    const url = sessionUrl({ ...linked });
    expect(url).toBeDefined();
    holdBody(FILLED.task, { harness: adapter.id, session: "s", url }, "coding");
    // A run the host starts has these taken away, so it cannot show its parent's link.
    const stripped = Object.entries({ ...linked }).filter(([name]) => !sessionEnv.includes(name));
    expect(sessionUrl(Object.fromEntries(stripped))).toBeUndefined();
  },
};

/** agentProblems runs every check and names those the adapter fails. */
export function agentProblems(subject: AgentSubject): string[] {
  return Object.entries(AGENT_CHECKS).flatMap(([name, check]) => {
    try {
      check(subject);
      return [];
    } catch {
      return [name];
    }
  });
}
