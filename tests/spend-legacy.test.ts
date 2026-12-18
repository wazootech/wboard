import { expect, test } from "bun:test";
import { openingSpend } from "@/backend/records.ts";
import type { SessionRecord } from "@/core/session.ts";
import { parseSpend } from "@/core/spend.ts";

const record = (delegation?: string) =>
  ({
    task: "acme/app#1",
    userId: 1,
    pilot: "ada",
    payer: "org",
    model: "m",
    harness: "h",
    adapter: "claude-managed",
    startedAt: 1,
    budgetCents: 500,
    ...(delegation && { delegation }),
  }) as unknown as SessionRecord;

test("a run with no delegation is a legacy line, and one with a delegation is not", () => {
  expect(openingSpend(record(), "sesn_1").legacy).toBe(true);
  expect(openingSpend(record("dlg_1"), "sesn_1").legacy).toBeUndefined();
});

test("the legacy flag survives parseSpend", () => {
  const legacy = openingSpend(record(), "sesn_1");
  expect(parseSpend(JSON.parse(JSON.stringify(legacy)))?.legacy).toBe(true);
  expect(parseSpend(JSON.parse(JSON.stringify(openingSpend(record("d"), "sesn_1"))))?.legacy).toBeUndefined();
});
