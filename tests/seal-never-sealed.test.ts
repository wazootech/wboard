import { describe, expect, test } from "bun:test";
import { evidenceStart } from "@/backend/review-policy/reviewer-evidence.ts";
import { CAPTURE_DEADLINE_MS } from "@/core/seal/rollup.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import type { Internal } from "@/worker/internal.ts";
import { NOW } from "./fixtures/event-draft.ts";
import { session } from "./fixtures/run-world.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";

const ENDED = NOW + 500;
const writer = session({ state: "completed", endedBy: "adapter", endedAt: ENDED });
const internalOf = (seals: CheckpointSeal[]) =>
  ({ sealsFor: async () => seals, sealsSince: async () => 0 }) as unknown as Internal;

describe("a writer that never sealed (#417)", () => {
  test("exactly twice the deadline still waits; one millisecond later fails", async () => {
    const edge = ENDED + 2 * CAPTURE_DEADLINE_MS;
    expect(await evidenceStart(internalOf([]), writer, edge)).toEqual({ wait: true });
    const late = await evidenceStart(internalOf([]), writer, edge + 1);
    expect(late).toEqual({ wait: false, failed: "evidence unsettled (never sealed), so a person reviews" });
  });

  test("a run past the limit that has a seal is not called never sealed", async () => {
    const missing = seal({ runId: writer.id, scopes: [scope({ status: "missing", failure: "github_unavailable" })] });
    const result = await evidenceStart(internalOf([missing]), writer, ENDED + 3 * CAPTURE_DEADLINE_MS);
    expect(result.failed ?? "").not.toContain("never sealed");
  });

  test("long after the deadline, a writer whose seals are all superseded waits", async () => {
    // The two seals supersede each other on purpose: none is left standing, so the writer still waits.
    const a = seal({ id: "seal_a", runId: writer.id, supersedesSealId: "seal_b" });
    const b = seal({ id: "seal_b", runId: writer.id, supersedesSealId: "seal_a" });
    const result = await evidenceStart(internalOf([a, b]), writer, ENDED + 3 * CAPTURE_DEADLINE_MS);
    expect(result).toEqual({ wait: true });
  });

  test("long after the deadline, a run no seal applies to starts its review", async () => {
    const legacy = { ...writer, legacy: true };
    const result = await evidenceStart(internalOf([]), legacy, ENDED + 3 * CAPTURE_DEADLINE_MS);
    expect(result).toEqual({ wait: false });
  });
});
