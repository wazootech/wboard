import { expect, test } from "bun:test";
import { CAPTURE_DEADLINE_MS } from "@/core/seal/rollup.ts";
import { sealRun } from "@/worker/seal-run.ts";
import { scopeFor } from "@/backend/review-policy/seal-scope.ts";
import { NOW } from "./fixtures/event-draft.ts";
import { down, gh, good, sealWorld } from "./fixtures/seal-world.ts";

const ENDED = NOW + 500;

test("a completed writer is sealed ready, with the branch head as its end", async () => {
  gh.source = good();
  const { deps, put, store } = sealWorld();
  const run = put("ws_1");
  expect(await sealRun(deps, run)).toBe("evidence_settled");
  const [seal] = store.forRun("ws_1");
  expect(seal?.scopes[0]).toMatchObject({ status: "ready", endRef: "h".repeat(40), branch: "wboard-7" });
  // Sealing again learns nothing, so it adds no row.
  await sealRun(deps, run);
  expect(store.forRun("ws_1")).toHaveLength(1);
});

test("a GitHub failure is missing and retried without new rows, then an error at the deadline", async () => {
  gh.source = down();
  const { deps, put, store, clock } = sealWorld();
  const run = put("ws_1");
  expect(await sealRun(deps, run)).toBe("provider_completed");
  clock.at += 60_000;
  expect(await sealRun(deps, run)).toBe("provider_completed");
  expect(store.forRun("ws_1")).toHaveLength(1);
  expect(store.settlement(run, clock.at).state).toBe("provider_completed");
  clock.at = ENDED + CAPTURE_DEADLINE_MS;
  expect(await sealRun(deps, run)).toBe("settlement_failed");
  const seals = store.forRun("ws_1");
  expect(seals).toHaveLength(2);
  expect(seals[1]?.scopes[0]).toMatchObject({ status: "error", failure: "github_unavailable" });
  // A failed seal is left for a person: it is not retried.
  gh.source = good();
  expect(await sealRun(deps, run)).toBe("settlement_failed");
  expect(store.forRun("ws_1")).toHaveLength(2);
});

test("a partial file list is an error at once", async () => {
  const source = good();
  gh.source = { ...source, compare: async () => ({ ...(await good().compare("a", "b")), expected: 5 }) };
  const { deps, put } = sealWorld();
  expect(await sealRun(deps, put("ws_1"))).toBe("settlement_failed");
});

test("a fixer is sealed like a writer, and a reviewer or a legacy run is not", async () => {
  gh.source = good();
  const { deps, put, store } = sealWorld();
  expect(await sealRun(deps, put("ws_f", { fixes: "ws_1" } as never))).toBe("evidence_settled");
  expect(await sealRun(deps, put("ws_r", { review: { writer: "ws_1" } } as never))).toBeUndefined();
  expect(await sealRun(deps, put("ws_l", { legacy: true }))).toBeUndefined();
  expect(store.forRun("ws_r")).toHaveLength(0);
  expect(store.forRun("ws_l")).toHaveLength(0);
});

test("a run that is still live, or ended before seals began, is not sealed", async () => {
  gh.source = good();
  const { deps, put, store } = sealWorld();
  expect(await sealRun(deps, put("ws_a", { state: "running", endedAt: undefined }))).toBeUndefined();
  expect(await sealRun(deps, put("ws_b", { endedAt: NOW - 1 }))).toBeUndefined();
  expect(store.forRun("ws_b")).toHaveLength(0);
});

test("with review off nothing is read or written", async () => {
  const source = good();
  gh.source = source;
  const { deps, put, store } = sealWorld({ review: false });
  expect(await sealRun(deps, put("ws_1"))).toBeUndefined();
  expect(store.forRun("ws_1")).toHaveLength(0);
  expect(source.calls).toEqual([]);
});

test("a seal write failure throws to the caller, and the next try seals", async () => {
  gh.source = good();
  const { deps, put, store, fail } = sealWorld();
  const run = put("ws_1");
  fail.seal = true;
  await expect(sealRun(deps, run)).rejects.toThrow("storage down");
  fail.seal = false;
  expect(await sealRun(deps, run)).toBe("evidence_settled");
  expect(store.forRun("ws_1")).toHaveLength(1);
});

test("a repository the server can get no token for is missing, to be retried (#365)", async () => {
  const { deps, put } = sealWorld();
  deps.review!.reader = async () => {
    throw new Error("the App could not mint a token");
  };
  const scope = await scopeFor(deps.review!, put("ws_1"), ENDED);
  expect(scope).toMatchObject({ status: "missing", failure: "github_unavailable", endRef: null });
});
