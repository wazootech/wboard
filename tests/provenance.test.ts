import { expect, test } from "bun:test";
import { provenance, type CardRead } from "@/hosted/spend.ts";

const read = (cursor: number, failed?: string): CardRead<unknown> => ({
  cursor,
  inputs: failed ? {} : { spend: { sessions: 1, unknown: 0, knownCents: 5 } },
  data: new Map(),
  ...(failed ? { failed } : {}),
});
const presence = { records: 2, evaluatedAt: 1000 };

test("the cursor is the lowest of the reads, not the highest", () => {
  expect(provenance([read(5), read(7)], presence, 9).cursor).toBe(5);
});

test("a failed read is named and does not set the cursor", () => {
  const out = provenance([read(7), read(0, "reviews")], presence, 9);
  expect(out.cursor).toBe(7);
  expect(out.inputs.failed).toEqual(["reviews"]);
});

test("with every read failed the cursor is 0 and both are named", () => {
  const out = provenance([read(0, "spend"), read(0, "reviews")], presence, 9);
  expect(out.cursor).toBe(0);
  expect(out.inputs.failed).toEqual(["spend", "reviews"]);
});

test("the presence time is the one passed in, however often it is called", () => {
  const a = provenance([read(1)], presence, 9);
  const b = provenance([read(1)], presence, 10);
  expect(a.inputs.presence?.evaluatedAt).toBe(1000);
  expect(b.inputs.presence?.evaluatedAt).toBe(1000);
});
