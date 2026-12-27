import { newRecord } from "@/backend/records.ts";
import { Said } from "@/core/scm/transient.ts";
import { agentFor } from "@/agent/registry.ts";
import { type HostStartDeps, startOnHost } from "@/hosted/host-start.ts";
import { startReads } from "@/hosted/note-repository.ts";
import { forRole } from "@/hosted/role-terms.ts";
import type { TermsReply, TermsRequest } from "@/web/actions.ts";

const UNREAD = "Could not read the terms. Click Start to try again.";

/**
 * hostTerms shows the terms a Start on one of the person's hosts would grant, without granting or reserving anything.
 * It goes the way the Start goes, so a host or role the Start refuses is refused here in the same words.
 */
export async function hostTerms(deps: HostStartDeps, request: TermsRequest): Promise<TermsReply> {
  let reply: TermsReply = { fix: "This host opens the harness with no delegation, so there are no terms." };
  const look: HostStartDeps["look"] = async (place, pick) => {
    const pilot = { userId: deps.session.userId!, login: deps.session.login };
    const wanted = {
      pilot,
      task: request.task,
      model: pick?.model ?? agentFor(place.harness).model,
      payer: "personal" as const,
    };
    const run = { ...newRecord(wanted, deps.adapter, deps.now()), harness: place.harness };
    const reads = startReads(deps.note, request.task);
    const definition = await deps.stamp?.(request.task, pick?.sha, reads.own);
    const result = await deps.internal.start({
      run,
      models: [run.model],
      preview: true,
      repo: await reads.repo(),
      supersedes: request.supersedes,
      definition,
    });
    if (result.kind === "refused") reply = { fix: result.reason };
    else if (result.kind !== "terms" && result.kind !== "changed") reply = { fix: "The terms could not be read." };
    else {
      const { kind: _, ...view } = result;
      reply = { ...view, termsHash: forRole(view.termsHash, request.role) };
    }
  };
  try {
    // A look records no factory refusal: nothing was asked to start.
    const internal = { ...deps.internal, factoryRefused: undefined };
    await startOnHost({ ...deps, internal, look }, request, async () => {});
    return reply;
  } catch (error) {
    if (error instanceof Said) return { fix: error.message };
    console.error("wboard terms:", error);
    return { fix: UNREAD };
  }
}
