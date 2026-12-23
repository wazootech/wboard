import { expect, test } from "bun:test";
import { failureReason, isSpoiled, REASON_CHARS, SPOILED } from "@/host/failure-reason.ts";
import { hostWorld } from "./fixtures/host-world.ts";

const json = (fields: Record<string, unknown>) => JSON.stringify({ type: "result", ...fields });

test("an error result gives its first line, cleaned, short and with no token", () => {
  const result = `API Error: 401 bad key sk-ant-abc123 \u001b[31m Bearer abc.def ${"a1".repeat(20)}\nthe prompt`;
  expect(failureReason(json({ subtype: "success", is_error: true, result }))).toBe(
    "API Error: 401 bad key [redacted] \\u{1b}[31m [redacted] [redacted]",
  );
  expect(failureReason(json({ is_error: true, result: "no ".repeat(200) }))).toHaveLength(REASON_CHARS);
});

test("an error subtype is named, with the first of its errors", () => {
  expect(failureReason(json({ subtype: "error_max_turns", is_error: true }))).toBe("error_max_turns");
  const failed = json({ subtype: "error_during_execution", errors: ["socket closed\nat x"] });
  expect(failureReason(`[${failed}]`)).toBe("error_during_execution: socket closed");
});

test("a final message that is no error, and other output, give nothing", () => {
  expect(failureReason(json({ subtype: "success", is_error: false, result: "secret plan" }))).toBeUndefined();
  expect(failureReason("plain text")).toBeUndefined();
});

test("a failed run logs the reason Claude Code printed on stdout", async () => {
  const lines: string[] = [];
  const stdout = json({ is_error: true, result: "Credit balance is too low" });
  const world = hostWorld(
    () => "",
    {},
    undefined,
    () => ({
      log: (line) => void lines.push(line),
      report: () => {},
      process: () => ({ done: Promise.resolve({ code: 1, stdout, stderr: "" }), kill: () => {} }),
    }),
  );
  const run = { type: "run", id: "hr_1", task: "acme/app#7", harness: "claude-code", by: "ada" } as const;
  world.deliver({ ...run, role: { kind: "writer" }, model: "claude-sonnet-5-5", budgetCents: 500 });
  await world.settle();
  expect(lines).toContain("hr_1 on acme/app#7 failed (exit code 1); reason: Credit balance is too low");
});

test("URL passwords, AWS keys, password values and Slack tokens are hidden", () => {
  // Joined so no scanner takes the made-up key for a real one.
  const key = ["AKIA", "ABCDEFGHIJKLMNOP"].join("");
  const result = `git https://bob:hunter2@host/r ${key} Password=hunter2&x xoxb-1-abc`;
  expect(failureReason(json({ is_error: true, result }))).toBe(
    "git https://[redacted]@host/r [redacted] Password=[redacted]&x [redacted]",
  );
});

const whole = json({ is_error: false, result: "WBOARD: DONE https://github.com/acme/app/pull/9" });

test("only cut off or mixed JSON counts as spoiled", () => {
  const event = JSON.stringify({ type: "item", text: "hi" });
  for (const spoiled of [whole.slice(0, -5), `${whole}\nstill serving`, `${whole}\n${event}`, `starting\n${whole}`])
    expect(isSpoiled(spoiled)).toBe(true);
  for (const fine of [whole, `${event}\n${event}`, `${event}\n${whole}\n`, "[info] done", "WBOARD: BLOCKED {x}", ""])
    expect(isSpoiled(fine)).toBe(false);
});

const init = JSON.stringify({ type: "system", subtype: "init" });
const said = JSON.stringify({ type: "assistant", message: { content: [] } });

test("Claude Code's events with no result are spoiled", () => {
  for (const spoiled of [init, `[${init}]`, `[${init},${said}]`, `${init}\n${said}\n`, `${init}\r\n\r\n${said}`])
    expect(isSpoiled(spoiled)).toBe(true);
  for (const fine of [`[${init},${whole}]`, `${init}\n${said}\n${whole}`]) expect(isSpoiled(fine)).toBe(false);
});

test("text that only quotes a `system/init` line, and then reports, keeps its report", () => {
  const report = "WBOARD: DONE https://github.com/acme/app/pull/9";
  const texts = [`${init}\n${report}`, `${init}\n\nThat was the line.\n${report}`, `It printed:\n${init}\n${report}`];
  for (const text of texts) expect(isSpoiled(text)).toBe(false);
  expect(isSpoiled(`${init}\n{"type":"assist`)).toBe(true);
});

test("a run with spoiled output ends failed with a plain reason and no report", async () => {
  const stdout = `${whole}\nstill serving`;
  const world = hostWorld(
    () => "",
    {},
    undefined,
    () => ({
      report: () => {},
      process: () => ({ done: Promise.resolve({ code: 0, stdout, stderr: "" }), kill: () => {} }),
    }),
  );
  const run = { type: "run", id: "hr_1", task: "acme/app#7", harness: "claude-code", by: "ada" } as const;
  world.deliver({ ...run, role: { kind: "writer" }, model: "claude-sonnet-5-5", budgetCents: 500 });
  await world.settle();
  const sent = JSON.parse(world.toServer.at(-1) ?? "{}") as Record<string, unknown>;
  expect(sent).toMatchObject({ state: "ended", failed: true, reason: SPOILED });
  expect(sent.report).toBeUndefined();
});
