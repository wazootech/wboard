import { expect, test } from "bun:test";
import { parseCommandLine } from "@/cli/options.ts";
import { type Child, holdWhile, NOT_FOUND, RENEW_MS, type RunDeps } from "@/commands/run.ts";
import { PresenceError } from "@/presence/client.ts";
import type { PresenceInput, PresenceRecord } from "@/presence/types.ts";

const INPUT: PresenceInput = { task: "acme/app#7", session: "m:human", harness: "human", activity: "coding" };

/** Harness is a fake world for holdWhile: a presence server, a child, a clock and signals that the test drives. */
interface Harness {
  deps: RunDeps;
  log: string[];
  /** tick fires the renew timer, as if RENEW_MS passed. */
  tick: () => void;
  /** signal sends a signal to wboard. */
  signal: (name: NodeJS.Signals) => void;
  /** exit ends the child with a code. */
  exit: (code: number) => void;
}

function harness(options: { refuse?: boolean; cannotStart?: boolean } = {}): Harness {
  const log: string[] = [];
  let tick = () => {};
  let onSignal: (signal: NodeJS.Signals) => void = () => {};
  let exit: (code: number) => void = () => {};
  const record = { ...INPUT, login: "ada", claimedAt: 0, seenAt: 0, expiresAt: 0 } satisfies PresenceRecord;
  const deps: RunDeps = {
    client: {
      put: async (input) => {
        log.push(`put ${input.task}`);
        if (options.refuse) throw new PresenceError("acme/app#7 is held by eve");
        return record;
      },
      release: async (task) => void log.push(`release ${task}`),
    },
    spawn: (argv) => {
      if (options.cannotStart) throw new Error(`no such command: ${argv[0]}`);
      log.push(`spawn ${argv.join(" ")}`);
      const exited = new Promise<number>((resolve) => (exit = resolve));
      return { exited, kill: (signal) => log.push(`kill ${signal}`) } satisfies Child;
    },
    every: (ms, fn) => {
      log.push(`every ${ms}`);
      tick = fn;
      return () => log.push("stop renewing");
    },
    onSignal: (handler) => {
      onSignal = handler;
      return () => log.push("stop forwarding");
    },
    warn: (line) => log.push(`warn ${line}`),
    claimed: async (held) => void log.push(`claimed as ${held.login}`),
  };
  return { deps, log, tick: () => tick(), signal: (name) => onSignal(name), exit: (code) => exit(code) };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("run holds the task while the command runs, renews it, and passes the exit code through", async () => {
  const h = harness();
  const done = holdWhile(INPUT, ["make", "test"], h.deps);
  await settle();
  h.tick();
  h.signal("SIGTERM");
  h.exit(3);
  expect(await done).toBe(3);
  expect(h.log).toEqual([
    "put acme/app#7",
    "claimed as ada",
    "spawn make test",
    `every ${RENEW_MS}`,
    "put acme/app#7",
    "kill SIGTERM",
    "stop renewing",
    "stop forwarding",
    "release acme/app#7",
  ]);
});

test("a task someone else holds never starts the command", async () => {
  const h = harness({ refuse: true });
  await expect(holdWhile(INPUT, ["make"], h.deps)).rejects.toThrow("held by eve");
  await settle();
  expect(h.log).toEqual(["put acme/app#7"]);
});

test("a command that cannot start exits 127 and lets the task go", async () => {
  const h = harness({ cannotStart: true });
  expect(await holdWhile(INPUT, ["nope"], h.deps)).toBe(NOT_FOUND);
  expect(h.log.at(-1)).toBe("release acme/app#7");
  expect(h.log.some((line) => line.startsWith("warn could not start the command"))).toBe(true);
});

test("a failed renewal is reported and the command keeps running", async () => {
  const h = harness();
  const done = holdWhile(INPUT, ["sleep"], h.deps);
  await settle();
  h.deps.client.put = async () => Promise.reject(new Error("server down"));
  h.tick();
  await settle();
  h.exit(0);
  expect(await done).toBe(0);
  expect(h.log).toContain("warn could not renew acme/app#7: server down");
});

test("everything after -- is the command, untouched; options before it are wboard's", () => {
  const parsed = parseCommandLine(["run", "acme/app#7", "--note", "x", "--", "claude", "-p", "--json", "hi"]);
  expect(parsed.positionals).toEqual(["run", "acme/app#7"]);
  expect(parsed.rest).toEqual(["claude", "-p", "--json", "hi"]);
  expect(parsed.values.note).toBe("x");
  expect(parseCommandLine(["claim", "acme/app#7"]).rest).toBeUndefined();
});
