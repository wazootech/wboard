import type { OrgPolicy } from "@/backend/payer.ts";
import { orgReviewPolicy } from "@/backend/review-policy/policy.ts";
import { definitionOf, envelopeOf } from "@/core/definition/build.ts";
import { stampOf } from "@/core/definition/hash.ts";
import type { DefinitionStamp } from "@/core/definition/types.ts";
import type { ConfigRead } from "@/hosted/board-config.ts";

/** StampSources is where a stamp's inputs come from. */
export interface StampSources {
  /** read gives the org's `wboard.yml` and the hash of its raw bytes. */
  read: () => Promise<ConfigRead>;
  /** payer gives the org's payer policy. */
  payer: () => Promise<OrgPolicy>;
}

/**
 * currentStamp is the definition identity a grant made now would carry: the config's `models.default` and the review
 * policy, the org's payer policy and configured model allowlist, and the hash of `wboard.yml`. It never reads the
 * paying key's model list or a request's cap.
 */
export async function currentStamp(sources: StampSources): Promise<DefinitionStamp> {
  const [{ config, sourceHash }, payer] = await Promise.all([sources.read(), sources.payer()]);
  const definition = definitionOf({ modelsDefault: config.models?.default ?? "", review: orgReviewPolicy() });
  const envelope = envelopeOf({ modelsAllow: config.models?.allow ?? [], payer });
  return stampOf({ definition, envelope }, [sourceHash]);
}
