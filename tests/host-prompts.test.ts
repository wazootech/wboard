import { expect, test } from "bun:test";
import { fixerPrompt, TOOL_HINT, writerPrompt } from "@/host/prompts.ts";

test("host writer and fixer prompts say a refused command is not a blocker", () => {
  expect(writerPrompt("wazootech/wboard#1", 500, "/w")).toContain(TOOL_HINT);
  const ask = { task: "wazootech/wboard#1", pullRequest: "wazootech/wboard#2", round: 1, budgetCents: 500 };
  expect(fixerPrompt(ask, "none", "/w")).toContain(TOOL_HINT);
});
