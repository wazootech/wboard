import { hostAdapter } from "@/backend/host-adapter.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import type { SourceWriter } from "@/core/scm/provider.ts";
import { type SyncDeps, syncOrg } from "@/worker/cloud-sync.ts";
import { hostLinkFor } from "@/worker/host-link.ts";
import type { Internal } from "@/worker/internal.ts";
import type { PresenceStub } from "@/worker/route.ts";

/**
 * hostReview is the org's review settings for runs on people's hosts (#256). A host run bills the person's own Claude
 * subscription, so its payer is `personal`. Its fixer pushes with the person's own git credentials on their machine,
 * so wboard mints nothing for it: the empty token here never leaves the Worker, because the host adapter sends no
 * credential. It has no merge credential and auto-merge is off: the author's own host gave the verdict.
 */
export function hostReview(settings: ReviewSettings | undefined, org: string): ReviewSettings | undefined {
  if (!settings) return undefined;
  // A host reviewer runs on the author's own machine, so its verdict is advisory: it never merges with the org's
  // credential, and a MERGE goes to a person.
  const policy = { ...settings.policy, autoMerge: false };
  const merge: SourceWriter["merge"] = async () => ({
    ok: false,
    refusal: "not_granted",
    detail: "a host run never merges with the org's credential",
  });
  const access: SourceWriter["access"] = async (repo) => {
    const locator = settings.directory.locatorOf(repo);
    if (locator?.split("/")[0] !== org.toLowerCase())
      return { ok: false, refusal: "not_granted", detail: "not the org's" };
    const value = {
      token: "",
      expiresAt: null,
      capabilities: ["push_branch", "open_change", "update_change", "comment"] as const,
    };
    return {
      ok: true,
      value: { ...value, capabilities: [...value.capabilities] },
      as: { account: "", handle: "host" },
    };
  };
  const write = { ...settings.provider.write, merge, access };
  // Drop the owner so the reader never picks the org's merge secret: a host run reads with the read-only token.
  const reader: ReviewSettings["reader"] = (repo) => settings.reader(repo);
  return { ...settings, policy, payer: "personal", reader, provider: { ...settings.provider, write } };
}

/** syncHosts runs the review loop for one org's runs on people's hosts, on the same cron as the cloud's. */
export function syncHosts(org: string, presence: PresenceStub, internal: Internal, review?: ReviewSettings) {
  const deps: SyncDeps = {
    adapter: hostAdapter(hostLinkFor(org, presence)),
    internal,
    now: Date.now,
    review: hostReview(review, org),
  };
  return syncOrg(deps);
}
