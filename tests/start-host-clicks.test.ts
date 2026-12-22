import { expect, test } from "bun:test";
import { PAGE as page } from "@/web/assets.ts";

// The page's script is plain browser code, so the Start click is read out of it and run with a fake fetch.
const source = /\/\/ startTermsStart\n([\s\S]*?)\/\/ startOptionsStart/.exec(page.replaceAll("\r\n", "\n"))?.[1] ?? "";

const refusal = {
  changed: ["model"],
  reason: "needs a superseding delegation",
  continues: { delegation: "dlg_1", writeRuns: 1, max: 3 },
  termsHash: "old",
  labels: { bits: "supervised", payer: "you pay" },
  terms: {
    workItem: "acme/app#7",
    payer: { value: { payer: "personal" } },
    expiresAt: { value: Date.now() + 3_600_000 },
    budgetCeilingCents: { value: 500 },
    maxWriteRuns: { value: 3 },
    model: { value: { chosen: "m" } },
    bits: { value: {} },
  },
};

test("a host Start its open delegation refuses offers new terms, and the second click supersedes it", async () => {
  const sent: Record<string, unknown>[] = [];
  const replies = [Response.json(refusal, { status: 409 }), Response.json({ ok: true })];
  const fetcher = async (_url: string, init: { body: string }) => {
    sent.push(JSON.parse(init.body));
    return replies.shift();
  };
  const start = new Function("fetch", "token", `${source}; return start;`)(fetcher, "tok") as (
    card: object,
  ) => Promise<void>;
  const button = { disabled: false, textContent: "Start" };
  const line = { textContent: "", title: "" };
  const pick = { choice: "r1|claude-code", role: "" };
  const card = { task: "acme/app#7", button, line, turn: 0, shown: { ...pick, entry: {} } };

  await start(card);
  expect(button).toMatchObject({ textContent: "Start with new terms", disabled: false });
  expect(line.textContent).toContain("Refused: model needs a superseding delegation");
  expect(sent[0]?.supersedes).toBeUndefined();

  await start(card);
  expect(sent[1]?.supersedes).toBe("dlg_1");
  expect(button.textContent).toBe("Sent");
  expect(sent).toHaveLength(2);
});
