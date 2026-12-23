import { Said } from "@/core/scm/transient.ts";
import { IMPLICIT_POLICY, policyOf } from "@/backend/org-policy.ts";
import type { OrgPolicy } from "@/backend/payer.ts";
import type { PersonBindings } from "@/hosted/person-bindings.ts";
import { orgReviewPolicy } from "@/core/definition/policy.ts";
import { definitionOf, envelopeOf } from "@/core/definition/build.ts";
import { stampOf } from "@/core/definition/hash.ts";
import type { DefinitionStamp } from "@/core/definition/types.ts";
import type { ConfigRead } from "@/hosted/board-config.ts";
import { type FactoryReader, factoryPin, type OwnRead } from "@/hosted/factory-stamp.ts";

/** StampSources is where a stamp's inputs come from. */
export interface StampSources {
  /** read gives the org's `wboard.yml` and the hash of its raw bytes. */
  read: () => Promise<ConfigRead>;
  /** payer gives the org's payer policy. */
  payer: () => Promise<OrgPolicy>;
  /** factory reads a repository's factory; unset while `WBOARD_FACTORY` is off, so nothing new is called. */
  factory?: FactoryReader;
}

/** boardStamp is the stamp source a hosted board's Start uses: the org's config read and its payer policy. */
export const boardStamp =
  (read: StampSources["read"], bindings?: PersonBindings, factory?: FactoryReader) =>
  (task?: string, commit?: string, own?: OwnRead) =>
    currentStamp(
      { read, payer: async () => (bindings ? policyOf(await bindings.orgBindings()) : IMPLICIT_POLICY), factory },
      task,
      commit,
      own,
    );

/**
 * currentStamp is the definition identity a grant made now would carry: the config's `models.default` and the review
 * policy, the org's payer policy and configured model allowlist, and the hash of `wboard.yml`. It never reads the
 * paying key's model list or a request's cap. A `commit`, a picked role's, must be the one the factory was read at.
 */
export async function currentStamp(
  sources: StampSources,
  task?: string,
  commit?: string,
  own?: OwnRead,
): Promise<DefinitionStamp> {
  const [{ config, sourceHash }, payer] = await Promise.all([sources.read(), sources.payer()]);
  const base = definitionOf({ modelsDefault: config.models?.default ?? "", review: orgReviewPolicy() });
  const allow = config.models?.allow ?? [];
  const envelope = envelopeOf({ modelsAllow: allow, payer });
  // Only the work item's own repository governs; with the switch off, the stamp is as before.
  if (sources.factory && !task) throw new Error("a factory stamp needs a work item");
  const pin = sources.factory && task ? await factoryPin(sources.factory, task, allow, own) : undefined;
  if (commit && pin?.sha !== commit) throw new Said("the factory changed while this Start was read: start again");
  if (!pin) {
    const stamp = stampOf({ definition: base, envelope }, [sourceHash]);
    // Said only after a read that found none; a failed read threw above.
    return sources.factory ? { ...stamp, noFactory: true } : stamp;
  }
  const definition = { ...base, factory: pin.input };
  return stampOf({ definition, envelope, factory: pin.stamp }, [sourceHash, pin.source]);
}
