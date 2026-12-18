import { newRecord } from "@/backend/records.ts";
import { type PayerChoice, resolvePayer } from "@/backend/payer.ts";
import type { Payer } from "@/core/spend.ts";
import { type CloudDeps, cloudStart } from "@/hosted/cloud-start.ts";
import { TermsChanged } from "@/hosted/start-reserve.ts";
import type { ChangedTerms, StartRequest, TermsReply, TermsRequest } from "@/web/actions.ts";

/** PayerPick is who pays for a cloud Start, and why when that is not what the person asked for. */
interface PayerPick {
  payer: Payer;
  reason?: string;
}

/** pickPayer says who would pay, or throws the reason nobody can. A payer that must change is named with its reason. */
function pickPayer(choice: PayerChoice): PayerPick {
  const resolved = resolvePayer(choice);
  if (resolved.kind === "refuse") throw new Error(resolved.reason);
  return resolved.kind === "pay" ? { payer: resolved.payer } : { payer: resolved.instead, reason: resolved.reason };
}

/** cloudTerms shows the terms a cloud Start would grant, without granting or reserving anything. */
export async function cloudTerms(deps: CloudDeps, choice: PayerChoice, request: TermsRequest): Promise<TermsReply> {
  if (deps.session.userId === undefined) return { fix: "Sign out and in again to start cloud sessions." };
  try {
    const { payer, reason } = pickPayer(choice);
    const pilot = { userId: deps.session.userId, login: deps.session.login };
    const run = newRecord({ pilot, task: request.task, model: request.harness, payer }, deps.adapter, deps.now());
    const models = (await deps.models()).models.map((model) => model.id);
    const result = await deps.internal.start({ run, models, payerReason: reason, preview: true });
    if (result.kind !== "terms") return { fix: "The terms could not be read." };
    return { terms: result.terms, termsHash: result.termsHash, labels: result.labels };
  } catch (error) {
    return { fix: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * cloudStartWithTerms starts a cloud run on the terms the person saw. When they no longer hold it starts nothing and
 * answers the new terms, which the next click grants.
 */
export async function cloudStartWithTerms(
  deps: CloudDeps,
  choice: PayerChoice,
  request: StartRequest,
): Promise<ChangedTerms | undefined> {
  const { payer, reason } = pickPayer(choice);
  const shown = { termsHash: request.termsHash, payerReason: reason, supersedes: request.supersedes };
  try {
    await cloudStart(deps, request.task, request.harness, payer, undefined, shown);
    return undefined;
  } catch (error) {
    if (error instanceof TermsChanged) return { ...error.view, changed: ["terms"] };
    throw error;
  }
}
