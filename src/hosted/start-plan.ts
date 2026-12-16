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
  /** payer is who will actually pay: the org's key, or on `asks` the payer Start would offer instead. */
  payer: Payer | null;
  /** payerName names the payer for people, such as "the org's key". */
  payerName: string | null;
  /** payLabel says who pays for a Start, such as "the org's key pays", or that Start asks first. */
  payLabel: string | null;
  /** asks is true when the wanted payer cannot pay, so Start asks before another payer does. */
  asks: boolean;
  /** ready is false when Start would refuse. */
  ready: boolean;
  /** fix says what to change when ready is false. */
  fix?: string;
  /** note explains the question Start asks when `asks` is true. */
  note?: string;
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

/** cloudReady is true when the Worker has a cloud adapter and an org key to pay for it, as cloud Start needs. */
export function cloudReady(adapter: unknown, orgKey: string | undefined): boolean {
  return Boolean(adapter && orgKey);
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function notSetUp(orgKey: string | undefined): string {
  const missing = orgKey ? "MANAGED_AGENT_ID or MANAGED_ENVIRONMENT_ID" : "ANTHROPIC_API_KEY";
  return `Cloud sessions are not set up on this Worker: ${missing} is not set. Whoever runs this Worker sets it.`;
}

/** readStartPlan names the backend, model, and payer of the next cloud Start, or what to fix. It never launches anything. */
export async function readStartPlan(deps: StartPlanDeps): Promise<StartPlan> {
  const plan: StartPlan = {
    backend: CLOUD_BACKEND,
    model: null,
    payer: null,
    payerName: null,
    payLabel: null,
    asks: false,
    ready: false,
  };
  if (!deps.cloud || !deps.orgKey) return { ...plan, fix: notSetUp(deps.orgKey) };
  // Cloud Start needs the account ID that bindings are keyed by, so an older session must sign in again.
  if (!deps.bindings) return { ...plan, fix: "Sign out and in again to start cloud sessions." };

  const resolved = resolvePayer(await payerChoice(deps.bindings, undefined, CLOUD_PAYERS));
  let fix: string | undefined;
  if (resolved.kind === "refuse")
    fix = `${capital(resolved.reason)}. Ask an org owner to offer the org's key under the org's payer policy.`;
  else {
    const payer = resolved.kind === "pay" ? resolved.payer : resolved.instead;
    plan.payer = payer;
    plan.payerName = PAYER_LABEL[payer];
    plan.payLabel =
      resolved.kind === "pay" ? `${PAYER_LABEL[payer]} pays` : `asks first, then ${PAYER_LABEL[payer]} pays`;
    if (resolved.kind === "confirm") {
      plan.asks = true;
      plan.note = `${capital(resolved.reason)}. Start asks before ${PAYER_LABEL[payer]} pays instead. Choose the org's key under Pay with to skip the question.`;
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
    const message =
      "Could not list models with the org's key. Ask whoever runs this Worker to check ANTHROPIC_API_KEY, or try again.";
    return { ...plan, fix: fix ?? message };
  }
  if (listed.models.length === 0) {
    const message = "No model is allowed: models.allow in the org's wboard.yml matches none the org's key can use.";
    return { ...plan, fix: fix ?? message };
  }
  const saved = (await readPreferences(deps.bindings)).model;
  plan.model = listed.models.some((model) => model.id === saved) ? saved : (listed.default ?? null);
  return fix ? { ...plan, fix } : { ...plan, ready: true };
}
