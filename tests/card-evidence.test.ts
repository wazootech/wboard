import { expect, test } from "bun:test";
import { buildBoard } from "@/core/board.ts";
import type { CardEvidence } from "@/core/seal/view.ts";
import type { Task } from "@/core/task.ts";
import { runTools } from "@/mcp/run-tool.ts";
import type { LiveRun, MessageClient } from "@/presence/messages.ts";

const ID = "acme/app#7";
const END = "a".repeat(40);
const base: CardEvidence = {
  runId: "ws_1",
  state: "evidence_settled",
  unsettled: [],
  partial: false,
  nothingPushed: false,
  head: "unchecked",
  endRef: END,
};

function lineWith(evidence: CardEvidence, head?: string): string | undefined {
  const pull = head ? { number: 9, url: "u", state: "open" as const, draft: false, head } : undefined;
  const task = { id: ID, updatedAt: "", pull } as unknown as Task;
  const columns = buildBoard([task], new Map(), new Map(), new Map(), new Map([[ID, evidence]]));
  return columns.flatMap((c) => c.cards)[0]?.evidence?.line;
}

test("a card's evidence is judged against the pull request's live head", () => {
  expect(lineWith(base, END)).toBe("evidence settled");
  expect(lineWith(base, "b".repeat(40))).toBe("evidence stale");
  expect(lineWith(base)).toBe("evidence not checked");
});

test("a writer with no review still shows a failed seal", () => {
  const failed: CardEvidence = { ...base, state: "settlement_failed", unsettled: ["github_unavailable (o/r)"] };
  expect(lineWith(failed)).toBe("evidence failed: github_unavailable (o/r)");
});

test("a failure line also names the ready repositories", () => {
  const failed: CardEvidence = {
    ...base,
    state: "settlement_failed",
    unsettled: ["github_unavailable (o/b)"],
    ready: ["o/a"],
    partial: true,
  };
  expect(lineWith(failed)).toBe("evidence failed: github_unavailable (o/b); ready: o/a (partial)");
});

test("a run line ends with the evidence state and is otherwise unchanged", async () => {
  const run: LiveRun = { id: "ws_1", login: "ada", harness: "managed", task: ID };
  const lines = async (runs: LiveRun[]) => {
    const tool = runTools(() => ({ runs: async () => runs }) as unknown as MessageClient)[0];
    return (await tool?.run({})) as string;
  };
  const plain = await lines([run]);
  expect(await lines([{ ...run, evidence: "settlement_failed" }])).toBe(`${plain} evidence settlement_failed`);
});
