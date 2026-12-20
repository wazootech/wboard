import { expect, test } from "bun:test";
import { CAPTURE_DEADLINE_MS } from "@/core/seal/rollup.ts";
import { type EvidenceInput, evidenceLine, evidenceView } from "@/core/seal/view.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";

const base = { endedAt: 1000, now: 2000, role: "write" } as const;
const line = (input: Partial<EvidenceInput>) => evidenceLine(evidenceView({ seals: [], ...base, ...input }));
const failed = { status: "error", failure: "github_unavailable", endRef: null, patchIdentity: null } as const;

test("a run with no seal is pending", () => {
  expect(line({})).toBe("evidence pending");
});

test("a settled run says not checked until the live head is read, then settled or stale", () => {
  const seals = [seal()];
  expect(line({ seals })).toBe("evidence not checked");
  expect(line({ seals, heads: { "o/r": "head" } })).toBe("evidence settled");
  expect(line({ seals, heads: { "o/r": "moved" } })).toBe("evidence stale");
});

test("a failed seal names its failure and repository", () => {
  const view = evidenceView({ seals: [seal({ scopes: [scope({ ...failed })] })], ...base });
  expect(view?.state).toBe("settlement_failed");
  expect(view?.unsettled).toEqual(["github_unavailable (o/r)"]);
  expect(evidenceLine(view)).toBe("evidence failed: github_unavailable (o/r)");
});

test("a missing capture is pending, then failed past the deadline, never settled", () => {
  const missing = seal({ scopes: [scope({ ...failed, status: "missing" })] });
  expect(line({ seals: [missing] })).toBe("evidence pending");
  expect(line({ seals: [missing], now: 1000 + CAPTURE_DEADLINE_MS + 1 })).toContain("evidence failed");
});

test("a partial fixture with two scopes says partial", () => {
  const two = seal({ scopes: [scope(), scope({ ...failed, repository: "o/lib" })] });
  const view = evidenceView({ seals: [two], ...base });
  expect(view?.partial).toBe(true);
  expect(evidenceLine(view)).toBe("evidence failed: github_unavailable (o/lib); ready: o/r (partial)");
});

test("nothing pushed is its own known result", () => {
  const none = seal({ scopes: [scope({ endRef: null, patchIdentity: null })] });
  expect(line({ seals: [none] })).toBe("nothing pushed");
});

test("a legacy run says it predates seals and a reviewer shows no line", () => {
  expect(line({ role: "predates" })).toBe("no seal (predates seals)");
  expect(evidenceView({ seals: [], ...base, role: "read" })).toBeUndefined();
  expect(line({ role: "read" })).toBeUndefined();
});

test("a view carries no path and no diff", () => {
  const view = evidenceView({ seals: [seal()], ...base });
  expect(JSON.stringify(view)).not.toContain("a.ts");
});
