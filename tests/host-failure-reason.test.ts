import { expect, test } from "bun:test";
import { failureReason, REASON_CHARS } from "@/host/failure-reason.ts";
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
