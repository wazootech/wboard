import { Said } from "@/core/scm/transient.ts";
import { newRecord } from "@/backend/records.ts";
import { type PayerChoice, resolvePayer } from "@/backend/payer.ts";
import type { Payer } from "@/core/spend.ts";
import { CLOUD_RUNNER, type CloudDeps, cloudStart } from "@/hosted/cloud-start.ts";
import { CLOUD_ROLE_REFUSAL } from "@/hosted/factory-role.ts";
import { CLOUD_PAYERS, payerChoice } from "@/hosted/paid-start.ts";
import type { PersonBindings } from "@/hosted/person-bindings.ts";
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
  if (resolved.kind === "refuse") throw new Said(resolved.reason);
  return resolved.kind === "pay" ? { payer: resolved.payer } : { payer: resolved.instead, reason: resolved.reason };
}

/**
 * ourWords is what a card may say of a failure: its message when wboard wrote it, else a short one of wboard's, with
 * the cause logged. A runtime's own text never reaches the page.
 */
function ourWords(error: unknown): string {
  if (error instanceof Said) return error.message;
  console.error("wboard terms:", error);
  return "Could not read the terms. Click Start to try again.";
}

/** cloudTerms shows the terms a cloud Start would grant, without granting or reserving anything. */
export async function cloudTerms(
  deps: CloudDeps,
  bindings: PersonBindings | undefined,
  request: TermsRequest,
): Promise<TermsReply> {
  if (request.runner !== CLOUD_RUNNER) return { fix: "Only a cloud Start shows terms." };
  if (request.role) return { fix: CLOUD_ROLE_REFUSAL };
  if (deps.session.userId === undefined) return { fix: "Sign out and in again to start cloud runs." };
  try {
    const { payer, reason } = pickPayer(await payerChoice(bindings, request.payer, CLOUD_PAYERS));
    const pilot = { userId: deps.session.userId, login: deps.session.login };
    const run = newRecord({ pilot, task: request.task, model: request.harness, payer }, deps.adapter, deps.now());
    const models = (await deps.models()).models.map((model) => model.id);
    // The preview reads the repository too, so it offers what the click can prove; the click reads again (#250).
    const repo = await deps.note?.(request.task);
    const result = await deps.internal.start({
      run,
      models,
      payerReason: reason,
      preview: true,
      repo,
      supersedes: request.supersedes,
      definition: await deps.stamp?.(request.task),
    });
    if (result.kind === "changed") {
      const { terms, termsHash, labels, continues, ends, changed, reason: refused } = result;
      return { terms, termsHash, labels, continues, ends, changed, reason: refused };
    }
    if (result.kind === "refused") return { fix: result.reason };
    if (result.kind !== "terms") return { fix: "The terms could not be read." };
    return {
      terms: result.terms,
      termsHash: result.termsHash,
      labels: result.labels,
      ...(result.continues && { continues: result.continues }),
      ...(result.ends && { ends: result.ends }),
      ...(reason && { switched: reason }),
    };
  } catch (error) {
    return { fix: ourWords(error) };
  }
}

/**
 * cloudStartWithTerms starts a cloud run on the terms the person saw. When they no longer hold it starts nothing and
 * answers the new terms, which the next click grants.
 */
export async function cloudStartWithTerms(
  deps: CloudDeps,
  bindings: PersonBindings | undefined,
  request: StartRequest,
): Promise<ChangedTerms | undefined> {
  if (request.role) throw new Error(CLOUD_ROLE_REFUSAL);
  const { payer, reason } = pickPayer(await payerChoice(bindings, request.payer, CLOUD_PAYERS));
  const shown = { termsHash: request.termsHash, payerReason: reason, supersedes: request.supersedes };
  try {
    await cloudStart(deps, request.task, request.harness, payer, undefined, shown);
    return undefined;
  } catch (error) {
    if (error instanceof TermsChanged)
      return { ...error.view, changed: error.changed ?? ["terms"], reason: error.reason };
    throw error;
  }
}
