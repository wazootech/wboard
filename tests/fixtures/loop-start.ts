import type { NativeStatus } from "@/backend/contract.ts";
import { scopeFor } from "@/backend/review-policy/seal-scope.ts";
import type { Verdict } from "@/backend/review-policy/verdict.ts";
import type { ReviewPolicy } from "@/core/definition/policy.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import type { LoopProvider } from "./loop-providers.ts";
import { MERGING } from "./review-acting.ts";
import { world } from "./review-world.ts";
import { seal } from "./seal-fixtures.ts";

/** start runs the writer to done, seals what it pushed, and starts its reviewer. */
export async function start(on: LoopProvider, policy: ReviewPolicy = MERGING) {
  const w = world({}, { ...on.settings, policy });
  const writer = { ...w.writer, done: on.link, endedAt: w.now.at };
  const sealed = (await scopeFor(w.deps.review!, writer, w.now.at))!;
  w.deps.internal.sealsFor = async (runId) => [seal({ runId, scopes: [sealed] })];
  w.finish({ state: "idle", reason: "end_turn", report: { kind: "done", detail: on.link } });
  await syncOrg(w.deps);
  /** say ends the reviewer with `verdict` and lets wboard act. */
  const say = async (verdict: Verdict = "merge") => {
    const review = { verdict, summary: "", findings: { blocking: 0, minor: 0, nit: 0, items: [] } };
    w.adapter.sessions.get("fake_2")!.status = { state: "idle", reason: "end_turn", review } as NativeStatus;
    w.now.at += 1_000;
    await syncOrg(w.deps);
  };
  const reviewer = () => w.reviewers()[0]!;
  const action = () => reviewer().review?.action;
  return { ...w, sealed, say, reviewer, action };
}
