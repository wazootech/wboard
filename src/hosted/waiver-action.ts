import { sealAt, settlementFor } from "@/core/seal/gate-input.ts";
import { evidenceView } from "@/core/seal/view.ts";
import type { CaptureFailure, SettlementView } from "@/core/seal/types.ts";
import { MAX_WHY, REASON_CATEGORIES, type ReasonCategory } from "@/core/seal/waiver.ts";
import type { RunRecord } from "@/core/run.ts";
import type { Fetch } from "@/github/client.ts";
import { boardMayWaive } from "@/hosted/waiver-rules.ts";
import { livePatch } from "@/hosted/waiver-live.ts";
import { Refused } from "@/web/delegation-routes.ts";
import type { WaiverActions } from "@/web/run-routes.ts";
import { internalFor } from "@/worker/internal.ts";
import { PROFILE_PATH } from "@/worker/profile.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";

/** WaiverActionDeps is what a signed-in person's waiver needs. */
export interface WaiverActionDeps {
  org: string;
  presence: PresenceStub;
  session: { login: string; userId?: number; accessToken: string };
  fetch: Fetch;
}

/** WaiverTerms is what a person would sign: the run, each unsettled repository, and the live patch. */
export interface WaiverTerms {
  runId: string;
  state: SettlementView;
  sealId: string | null;
  unsettled: { repository: string; failure: CaptureFailure | "stale" | "no_seal" }[];
  pullRequest: string;
  headSha: string;
  patchIdentity: string;
  /** ownRun is true when the signer started the run: "waived by the person who started it". */
  ownRun: boolean;
}

/** signer is the signed-in person's account ID, once they have a profile on this board. */
async function signer(deps: WaiverActionDeps): Promise<number> {
  const { userId } = deps.session;
  if (userId === undefined) throw new Refused(403, "sign out and in again to waive evidence");
  const request = new Request(`https://presence.internal${PROFILE_PATH}${userId}`);
  request.headers.set(ORG_HEADER, deps.org);
  if (!(await deps.presence.fetch(request)).ok) throw new Refused(403, "no profile for you on this board yet");
  return userId;
}

/** unsettledRun is an ended write run whose evidence failed or that can have none, or a 404 or 409. */
async function unsettledRun(deps: WaiverActionDeps, runId: string) {
  const internal = internalFor(deps.org, deps.presence);
  const run: RunRecord | undefined = await internal.get(runId);
  if (!run) throw new Refused(404, "no such run");
  const ended = run.endedAt;
  if (!run.delegation || run.legacy || run.review || ended === undefined)
    throw new Refused(409, "nothing to waive: only an ended write run under a delegation has evidence");
  const role = ended >= ((await internal.sealsSince?.()) ?? Infinity) ? "write" : "predates";
  const seals = (await internal.sealsFor?.(run.id)) ?? [];
  const state = evidenceView({ seals, endedAt: ended, now: Date.now(), role })?.state;
  if (state !== "settlement_failed" && state !== "not_applicable")
    throw new Refused(409, `nothing to waive: the run's evidence is ${state}`);
  return { run, seals, state };
}

/** prepare reads everything a waiver rests on, fresh, and refuses unless this person may sign it now. */
async function prepare(deps: WaiverActionDeps, runId: string) {
  const userId = await signer(deps);
  const { run, seals, state } = await unsettledRun(deps, runId);
  const live = await livePatch(run, deps.session.accessToken, deps.fetch);
  const target = settlementFor(seals, live.headSha, Date.now());
  const seal = sealAt(seals, live.headSha);
  const unsettled: WaiverTerms["unsettled"] = seal
    ? target.unsettled.map((repository) => ({
        repository,
        failure: seal.scopes.find((s) => s.repository === repository)?.failure ?? "stale",
      }))
    : [{ repository: run.task.split("#")[0] as string, failure: "no_seal" }];
  if (unsettled.length === 0) throw new Refused(409, "nothing to waive: every repository is settled");
  const ownRun = run.userId === userId;
  // Last, so the settings and the permission are the ones that hold when the waiver is signed.
  await boardMayWaive(
    deps,
    unsettled.map((s) => s.repository),
    ownRun,
  );
  const terms: WaiverTerms = { runId: run.id, state, sealId: seal?.id ?? null, unsettled, ...live, ownRun };
  return { terms, seals, userId };
}

/** reasonOf takes the two things a person says; nothing else in the body is ever signed. */
function reasonOf(body: unknown): { reasonCategory: ReasonCategory; why: string } {
  const { reasonCategory, why } = (body ?? {}) as { reasonCategory?: unknown; why?: unknown };
  const category = REASON_CATEGORIES.find((name) => name === reasonCategory);
  if (!category) throw new Refused(400, `reasonCategory is one of ${REASON_CATEGORIES.join(", ")}`);
  const text = typeof why === "string" ? why.trim() : "";
  if (!text || text.length > MAX_WHY) throw new Refused(400, `why is 1 to ${MAX_WHY} characters`);
  return { reasonCategory: category, why: text };
}

/**
 * sameAsShown refuses a signature unless the body repeats what the preview showed. The values are only compared: what
 * is signed is always what the server read.
 */
function sameAsShown(body: unknown, terms: WaiverTerms): void {
  const { patchIdentity, sealId, unsettled } = (body ?? {}) as Record<string, unknown>;
  const again = "; read the preview again";
  if (
    patchIdentity === undefined ||
    sealId === undefined ||
    !Array.isArray(unsettled) ||
    !unsettled.every((name) => typeof name === "string")
  )
    throw new Refused(409, `send patchIdentity, sealId and unsettled from the preview${again}`);
  if (patchIdentity !== terms.patchIdentity) throw new Refused(409, `the patch changed since the preview${again}`);
  if (sealId !== terms.sealId) throw new Refused(409, `the evidence seal changed since the preview${again}`);
  const now = terms.unsettled.map((s) => s.repository).sort();
  if (JSON.stringify([...unsettled].sort()) !== JSON.stringify(now))
    throw new Refused(409, `the unsettled repositories changed since the preview${again}`);
}

/** waiverActions are the web view's waiver preview and signing for one signed-in person (#315). */
export function waiverActions(deps: WaiverActionDeps): WaiverActions {
  return {
    preview: async (runId) => (await prepare(deps, runId)).terms,
    async waive(runId, body) {
      const said = reasonOf(body);
      const { terms, seals, userId } = await prepare(deps, runId);
      sameAsShown(body, terms);
      const internal = internalFor(deps.org, deps.presence);
      if (!internal.signWaiver) throw new Refused(409, "this board cannot sign waivers");
      const waiver = await internal.signWaiver(terms.runId, {
        ...said,
        userId,
        sealId: terms.sealId,
        patchIdentity: terms.patchIdentity,
        headSha: terms.headSha,
        scopes: terms.unsettled.map((s) => s.repository),
      });
      const input = { waivers: [waiver], patchIdentity: terms.patchIdentity };
      const settlement = settlementFor(seals, terms.headSha, Date.now(), input);
      return { ...settlement, ownRun: terms.ownRun };
    },
  };
}
