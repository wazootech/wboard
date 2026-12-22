import type { WaiverView } from "@/core/seal/revocation.ts";
import { settlementOf } from "@/core/seal/rollup.ts";
import type { CheckpointSeal, SettlementView } from "@/core/seal/types.ts";

/** HeadCheck says whether a settled seal still matches the branch: current, stale, or unchecked (the live head was not read). */
export type HeadCheck = "current" | "stale" | "unchecked";

/** EvidenceView is a run's evidence as a card or run line shows it: settlement, then each failure, then partial. It holds no paths and no diff. */
export interface EvidenceView {
  state: SettlementView;
  /** unsettled names each repository not ready, as "<failure or status> (<owner/repo>)". */
  unsettled: string[];
  /** ready names each repository whose scope is ready, so a multi-repository failure shows them all. */
  ready?: string[];
  partial: boolean;
  /** nothingPushed is a known result: the run pushed nothing, so there is nothing to settle against. */
  nothingPushed: boolean;
  head: HeadCheck;
  /** predates is true for a legacy or pre-release run, which has no seal and never will. */
  predates?: boolean;
}

/** EvidenceInput is what a run's evidence is read from. */
export interface EvidenceInput {
  seals: readonly CheckpointSeal[];
  endedAt: number;
  now: number;
  /** role is write for a run that is sealed, predates for a legacy or pre-release one, and read for a reviewer. */
  role: "write" | "predates" | "read";
  /** heads maps a repository to its branch's live head, when the caller read it. */
  heads?: Record<string, string | null>;
}

const latestOf = (seals: readonly CheckpointSeal[]) => {
  const superseded = new Set(seals.map((s) => s.supersedesSealId));
  return seals.filter((s) => !superseded.has(s.id)).sort((a, b) => b.capturedAt - a.capturedAt)[0];
};

/** evidenceView reads a run's evidence, or undefined for a reviewer or other read-only run, which shows nothing. */
export function evidenceView(input: EvidenceInput): EvidenceView | undefined {
  if (input.role === "read") return undefined;
  const base = {
    unsettled: [] as string[],
    partial: false,
    nothingPushed: false,
    head: "unchecked" as HeadCheck,
  };
  if (input.role === "predates") return { ...base, state: "not_applicable", predates: true };
  const projection = settlementOf(input.seals, {
    applicable: true,
    endedAt: input.endedAt,
    now: input.now,
  });
  if (!("scopes" in projection)) return { ...base, state: projection.state };
  const scopes = latestOf(input.seals)?.scopes ?? [];
  const nothingPushed = scopes.length > 0 && scopes.every((s) => s.status === "ready" && s.endRef === null);
  const { heads } = input;
  const moved = scopes.some(
    (s) => s.endRef !== null && heads && s.repository in heads && heads[s.repository] !== s.endRef,
  );
  const read = scopes.every((s) => s.endRef === null || (heads && s.repository in heads));
  return {
    state: projection.state,
    unsettled: projection.scopes
      .filter((s) => s.state !== "ready")
      .map((s) => `${s.failure ?? s.state} (${s.repository})`),
    ready: projection.scopes.filter((s) => s.state === "ready").map((s) => s.repository),
    partial: projection.partial,
    nothingPushed,
    head: moved ? "stale" : read ? "current" : "unchecked",
  };
}

/** CardEvidence is a task's latest write run's evidence as the Worker sends it: the view, the run, and the end commit it sealed. */
export interface CardEvidence extends EvidenceView {
  runId: string;
  /** endRef is the commit the seal recorded; the board compares it with the pull request's live head. Absent when nothing was pushed or sealed. */
  endRef?: string;
  /** recaptureRefused says why the last recapture a person asked for stored nothing, and won't on a retry. */
  recaptureRefused?: string;
  /** waiver is the run's current signed waiver, withdrawn or not (#315). */
  waiver?: WaiverView;
}

/** evidenceOnCard words a card's evidence line, judging "stale" by the sealed end commit against the pull request's live head. */
export function evidenceOnCard(evidence: CardEvidence, liveHead?: string): CardEvidence & { line?: string } {
  const head: HeadCheck =
    evidence.endRef === undefined
      ? evidence.head
      : liveHead === undefined
        ? "unchecked"
        : liveHead === evidence.endRef
          ? "current"
          : "stale";
  const view = { ...evidence, head };
  return { ...view, line: evidenceLine(view) };
}

/** evidenceLine is the one line a card shows for a run's evidence, or undefined when it shows nothing. */
export function evidenceLine(view: (EvidenceView & { recaptureRefused?: string }) | undefined): string | undefined {
  if (!view) return undefined;
  if (view.state === "not_applicable") return view.predates ? "no seal (predates seals)" : undefined;
  const partial = view.partial ? " (partial)" : "";
  const ready = view.ready?.length ? `; ready: ${view.ready.join(", ")}` : "";
  const refused = view.recaptureRefused ? `; recapture refused: ${view.recaptureRefused}` : "";
  if (view.state === "settlement_failed")
    return `evidence failed: ${view.unsettled.join(", ")}${ready}${partial}${refused}`;
  if (view.state !== "evidence_settled") return `evidence pending${partial}`;
  if (view.nothingPushed) return "nothing pushed";
  if (view.head === "stale") return "evidence stale";
  return view.head === "unchecked" ? "evidence not checked" : "evidence settled";
}
