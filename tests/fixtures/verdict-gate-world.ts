import { signWaiver, type UnsignedWaiver, waiverKey } from "@/core/seal/waiver.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import type { FakeGitHubOptions } from "./fake-github.ts";
import { identityOf, reviewed } from "./review-acting.ts";
import { TASK } from "./review-world.ts";

/** NEW_HEAD and NEW_TIP are the head a rebase gives the pull request and the base branch's new tip. */
export const NEW_HEAD = "e".repeat(40);
export const NEW_TIP = "f".repeat(40);

/** AT_NEW_HEAD is the pull request's JSON once its head has moved to NEW_HEAD. */
export const AT_NEW_HEAD = { head: { sha: NEW_HEAD, ref: "wboard-7", repo: { full_name: "acme/app" } } };

/** ready is a world whose MERGE review has ended and not yet been acted on. */
export async function ready(github: FakeGitHubOptions = {}, settings?: Parameters<typeof reviewed>[1]) {
  const r = await reviewed(github, settings);
  r.say("fake_2", "merge");
  const tick = (ms = 0) => {
    r.now.at += ms;
    return syncOrg(r.deps);
  };
  /** records is the work item's stored verdicts, oldest first. */
  const records = () => r.verdicts.forWorkItem(TASK);
  /** merged is the commits wboard asked GitHub to merge. */
  const merged = () => r.merges().map((call) => (JSON.parse(call.body!) as { sha: string }).sha);
  return { ...r, tick, records, merged };
}

/** waiverAt is a waiver of the writer's run at the fake pull request's patch, over acme/app's seal scope `o/r`. */
export function waiverAt(runId: string, now: number, sealId: string | null, over: Partial<UnsignedWaiver> = {}) {
  return signWaiver(waiverKey("s"), {
    id: "waiver_11111111-2222-3333-4444-555555555555",
    org: "acme",
    runId,
    sealId,
    patchIdentity: identityOf(),
    headSha: NEW_HEAD,
    scopes: ["o/r"],
    supersedes: 0,
    waivedBy: "prof_00000000-0000-0000-0000-000000000001",
    reasonCategory: "capture_unavailable",
    why: "checked the diff by hand",
    whySalt: "0123456789abcdef0123456789abcdef",
    signedAt: now,
    expiresAt: now + 60 * 60_000,
    ...over,
  });
}
