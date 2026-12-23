import type { DefinitionStamp } from "@/core/definition/types.ts";
import type { StartTermsView } from "@/core/delegation/start-terms.ts";
import type { RunRecord } from "@/core/run.ts";
import type { RepoId } from "@/core/scm/types.ts";
import { FactoryRefused, type OwnRead } from "@/hosted/factory-stamp.ts";
import type { Reservation } from "@/worker/reserve.ts";
import type { Internal } from "@/worker/internal.ts";

/** StartTerms are the terms a person saw before the click, which a Start grants only if they still hold (#266). */
export interface ShownTerms {
  /** termsHash is the hash of the terms shown. */
  termsHash?: string;
  /** payerReason is why the shown payer pays; the click records it as the approval when the payer is not the org. */
  payerReason?: string;
  /** supersedes is the open delegation a Start with new terms replaces. */
  supersedes?: string;
  /** definition is the stamp the terms carry; a preview and its grant use the same one. */
  definition?: DefinitionStamp;
  /** repo is the work item's repository as the Worker just read it (#250). Never from a client. */
  repo?: RepoId;
}

/**
 * withStamp adds the current definition stamp to the shown terms, when there is a source of one. A run given a
 * delegation grants nothing, so it reads nothing.
 */
export async function withStamp(
  shown: ShownTerms,
  stamp?: (task?: string, commit?: string, own?: OwnRead) => Promise<DefinitionStamp | undefined>,
  delegation?: string,
  task?: string,
  internal?: Internal,
  commit?: string,
  own?: OwnRead,
): Promise<ShownTerms> {
  if (delegation) return shown;
  try {
    const definition = await stamp?.(task, commit, own);
    return definition ? { ...shown, definition } : shown;
  } catch (error) {
    if (error instanceof FactoryRefused && task) await recordRefusal(internal, task, error);
    throw error;
  }
}

/** recordRefusal leaves the refused Start's `decision_recorded` event; a failure to write it never hides the refusal. */
export async function recordRefusal(
  internal: Internal | undefined,
  task: string,
  error: FactoryRefused,
): Promise<void> {
  const sections = error.refusals.map((r) => r.section);
  const { refused: refusedTotal, ignored: ignoredTotal } = error.total;
  const record = {
    task,
    repo: error.repo,
    sha: error.sha,
    refused: sections,
    ignored: error.ignored,
    refusedTotal,
    ignoredTotal,
  };
  await internal?.factoryRefused?.(record).catch((failed: unknown) => {
    console.warn(`factory refusal for ${task} not recorded: ${failed instanceof Error ? failed.message : "failed"}`);
  });
}

/** TermsChanged is a Start refused because the terms changed since they were shown; nothing was granted or started. */
export class TermsChanged extends Error {
  constructor(
    readonly view: StartTermsView,
    readonly changed?: string[],
    readonly reason?: string,
  ) {
    super("the terms changed since they were shown");
  }
}

/**
 * reserveRun reserves a run under a delegation. A run given one is reserved under it (a reviewer or fixer under its
 * writer's); a Start with none grants its own delegation and reserves in the same step, so a refusal leaves no grant.
 */
export async function reserveRun(
  internal: Internal,
  wanted: RunRecord,
  models: string[],
  delegation: string | undefined,
  shown: ShownTerms = {},
): Promise<Reservation> {
  if (delegation) return internal.reserve({ ...wanted, delegation });
  const result = await internal.start({ run: wanted, models, ...shown });
  if (result.kind === "changed") throw new TermsChanged(result, result.changed, result.reason);
  if (result.kind === "terms") throw new Error("not started: the grant answered a preview");
  return result;
}
