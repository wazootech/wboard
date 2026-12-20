import type { NativeStatus } from "@/backend/contract.ts";
import type { RunRecord } from "@/core/run.ts";
import { credentialsFor, orgScoped } from "@/backend/review-policy/credentials.ts";
import { DEFAULT_REVIEW_POLICY, type ReviewPolicy } from "@/backend/review-policy/policy.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import type { Verdict } from "@/backend/review-policy/verdict.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { type FakeGitHubOptions, fakeGitHub } from "./fake-github.ts";
import { PR, TASK, world } from "./review-world.ts";

/** MERGING is a policy that lets wboard merge anything the gate passes. */
export const MERGING: ReviewPolicy = { ...DEFAULT_REVIEW_POLICY, autoMerge: true, deploys: true, publishes: true };

/** CREDENTIALS are acme's merge credential, as the Worker reads it from its secrets, and a fix credential. */
export const CREDENTIALS = {
  ...credentialsFor({ GITHUB_MERGE_TOKEN_ACME: "merge-token" }, "acme"),
  fix: orgScoped("acme", async () => ({ token: "fix-token" })),
};

/** FINDINGS is the reviewer's findings above an ITERATE verdict. */
export const FINDINGS = "BLOCKING: src/x.ts:1 x must be 2, not 1; set it to 2.";

/** reviewed runs a writer to done, starts its reviewer, and gives tools to end sessions, without syncing again. */
export async function reviewed(
  github: FakeGitHubOptions = {},
  settings: Partial<ReviewSettings> = { policy: MERGING, ...CREDENTIALS },
  limits?: { maxWriteRuns: number },
  writer: Partial<RunRecord> = {},
) {
  const gh = fakeGitHub(github);
  const w = world(writer, { fetch: gh.fetcher, ...settings }, limits);
  w.finish();
  await syncOrg(w.deps);
  const say = (nativeId: string, verdict: Verdict, summary = "", cents = 50) => {
    const session = w.adapter.sessions.get(nativeId)!;
    w.now.at += 1_000;
    session.usage.cents = cents;
    session.status = { state: "idle", reason: "end_turn", review: { verdict, summary } };
    if (verdict === "iterate") session.findings = FINDINGS;
  };
  const done = (nativeId: string, cents = 100) => {
    const session = w.adapter.sessions.get(nativeId)!;
    w.now.at += 1_000;
    session.usage.cents = cents;
    session.status = { state: "idle", reason: "end_turn", report: { kind: "done", detail: PR } } as NativeStatus;
  };
  const action = (round = 1) => w.reviewers().find((r) => r.review?.round === round)?.review?.action;
  const merges = () => gh.calls.filter((call) => call.method === "PUT");
  const fixers = () => w.store.forTask(TASK).filter((record) => record.fixes);
  return { ...w, gh, say, done, action, merges, fixers };
}
