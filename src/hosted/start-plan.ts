import { PAYER_LABEL, resolvePayer } from "@/backend/payer.ts";
import type { Config } from "@/config/types.ts";
import type { Payer } from "@/core/spend.ts";
import type { Fetch } from "@/github/client.ts";
import { allowedModels, modelsFor } from "@/hosted/models.ts";
import { CLOUD_PAYERS, payerChoice } from "@/hosted/paid-start.ts";
import type { PersonBindings } from "@/hosted/person-bindings.ts";
import { readPreferences } from "@/hosted/preferences.ts";

/** CLOUD_BACKEND names the backend a cloud Start runs on. */
export const CLOUD_BACKEND = "Claude Managed Agents";

/**
 * StartPlan is what a cloud Start would use right now (#162): the backend, the model, and who pays, named before
 * anything launches. When it cannot launch, `fix` says what to change.
 */
export interface StartPlan {
  backend: string;
  model: string | null;
  payer: Payer | null;
  /** payerName names the payer for people, such as "the org's key". */
  payerName: string | null;
  /** ready is false when Start would refuse or would ask before another payer pays. */
  ready: boolean;
  /** fix says what to change when ready is false. */
  fix?: string;
}

/** StartPlanDeps is what reading a start plan needs. */
export interface StartPlanDeps {
  bindings?: PersonBindings;
  /** cloud is true when the Worker has a Managed Agents adapter and an org key to pay for it. */
  cloud: boolean;
  orgKey?: string;
  config: () => Promise<Config>;
  anthropic?: Fetch;
}

const NOT_SET_UP =
  "Cloud sessions are not set up on this Worker. Ask an org owner to set ANTHROPIC_API_KEY, MANAGED_AGENT_ID, and MANAGED_ENVIRONMENT_ID.";

/** readStartPlan names the backend, model, and payer of the next cloud Start, or what to fix. It never launches anything. */
export async function readStartPlan(deps: StartPlanDeps): Promise<StartPlan> {
  const plan: StartPlan = { backend: CLOUD_BACKEND, model: null, payer: null, payerName: null, ready: false };
  if (!deps.cloud || !deps.orgKey) return { ...plan, fix: NOT_SET_UP };

  const resolved = resolvePayer(await payerChoice(deps.bindings, undefined, CLOUD_PAYERS));
  let fix: string | undefined;
  if (resolved.kind === "refuse")
    fix = `${resolved.reason}. Ask an org owner to offer the org's key under the org's payer policy.`;
  else {
    const payer = resolved.kind === "pay" ? resolved.payer : resolved.wanted;
    plan.payer = payer;
    plan.payerName = PAYER_LABEL[payer];
    if (resolved.kind === "confirm") {
      fix = `${resolved.reason}. Start asks before it does. Choose the org's key under Pay with to skip the question.`;
    }
  }

  const config = await deps.config().catch(() => undefined);
  if (!config)
    return { ...plan, fix: fix ?? "Could not read the org's wboard.yml. Check that it is valid, then reload." };
  const listed = await modelsFor(deps.orgKey, deps.anthropic).then(
    (all) => allowedModels(all, config.models),
    () => undefined,
  );
  if (!listed) {
    return {
      ...plan,
      fix: "Anthropic did not list models for the org's key. Ask an org owner to check ANTHROPIC_API_KEY.",
    };
  }
  if (listed.models.length === 0) {
    return {
      ...plan,
      fix: "No model is allowed: models.allow in the org's wboard.yml matches none the org's key can use.",
    };
  }
  const saved = (await readPreferences(deps.bindings)).model;
  plan.model = listed.models.some((model) => model.id === saved) ? saved : (listed.default ?? null);
  return fix ? { ...plan, fix } : { ...plan, ready: true };
}
