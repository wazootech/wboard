import { expect, test } from "bun:test";
import { fixerPrompt, writerPrompt } from "@/host/prompts.ts";

const ask = { task: "acme/app#7", pullRequest: "https://github.com/acme/app/pull/9", round: 2, budgetCents: 500 };
/** plain replaces the random boundary, so two prompts can be compared. */
const plain = (prompt: string) => prompt.replace(/FINDINGS-[\w-]+/g, "FINDINGS-x");

// The snapshot was taken before an agent could leave delivering to the host.
test("the prompts of an agent that delivers its own work are byte for byte as they were", () => {
  expect(writerPrompt(ask.task, 500, "/w")).toMatchSnapshot();
  expect(plain(fixerPrompt(ask, "BLOCKING: x", "/w", "Be brief."))).toMatchSnapshot();
});
