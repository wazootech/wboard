import type { NativeStatus } from "@/backend/contract.ts";
import type { RunRecord } from "@/core/run.ts";
import { DEFAULT_REVIEW_POLICY, type ReviewPolicy } from "@/backend/review-policy/policy.ts";
import type { TestSettings } from "./review-settings.ts";
import type { Verdict } from "@/backend/review-policy/verdict.ts";
import { binaryShasOf } from "@/backend/review-policy/binary-shas.ts";
import { patchIdentityOf } from "@/core/verdict/diff-hash.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { DIFF, type FakeGitHubOptions, FILES, fakeGitHub, HEAD_SHA } from "./fake-github.ts";
import { scope, seal } from "./seal-fixtures.ts";
import { PR, TASK, world } from "./review-world.ts";

/** MERGING is a policy that lets wboard merge anything the gate passes. */
export const MERGING: ReviewPolicy = { ...DEFAULT_REVIEW_POLICY, autoMerge: true, deploys: true, publishes: true };

/** CREDENTIALS are acme's merge credential, as the Worker reads it from its secrets, and a fix credential. */
export const CREDENTIALS: TestSettings = {
  mergeToken: "merge-token",
  mint: async () => ({ token: "fix-token" }),
};

/** FINDINGS is the reviewer's findings above an ITERATE verdict. */
export const FINDINGS = "BLOCKING: src/x.ts:1 x must be 2, not 1; set it to 2.";

const CLEAN = { blocking: 0, minor: 0, nit: 0, items: [] };

/** identityOf is the patch identity of what a fake GitHub answers, as a seal captures it. */
export function identityOf({ diff = DIFF, files = FILES, tree = [] }: FakeGitHubOptions = {}): string {
  return (
    patchIdentityOf({
      diff,
      changedFiles: files.length,
      maxFiles: 300,
      binaryShas: binaryShasOf(files.map((f) => ({ path: String(f.filename), sha: (f.sha as string) ?? null }))),
      modes: Object.fromEntries(tree.map((t) => [t.path, t.mode])),
    }) ?? "wbdiff-v1:sha256:none"
  );
}

/** reviewed runs a writer to done, starts its reviewer, and gives tools to end sessions, without syncing again. */
export async function reviewed(
  github: FakeGitHubOptions = {},
  settings: TestSettings = { policy: MERGING, ...CREDENTIALS },
  limits?: { maxWriteRuns: number },
  writer: Partial<RunRecord> = {},
) {
  const gh = fakeGitHub(github);
  const w = world(writer, { fetch: gh.fetcher, ...settings }, limits);
  // The writer's default seal is of the patch the fake pull request holds when it is reviewed.
  const sealed = identityOf(github);
  w.deps.internal.sealsFor = async (runId) =>
    w.seals[runId] ?? [seal({ runId, scopes: [scope({ endRef: HEAD_SHA, patchIdentity: sealed })] })];
  w.finish();
  await syncOrg(w.deps);
  // A live reviewer always reports its findings' counts; pass null for an older host, which sends none.
  const say = (nativeId: string, verdict: Verdict, summary = "", cents = 50, findings: object | null = CLEAN) => {
    const session = w.adapter.sessions.get(nativeId)!;
    w.now.at += 1_000;
    session.usage.cents = cents;
    const review = { verdict, summary, ...(findings && { findings }) };
    session.status = { state: "idle", reason: "end_turn", review } as NativeStatus;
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
