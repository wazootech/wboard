import { gate, type GateResult } from "@/backend/review-policy/gate.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import type { RunRecord } from "@/core/run.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import { objectionElsewhere } from "@/worker/other-names.ts";
import type { Reading } from "@/worker/review-seals.ts";
import { type Judged, judgeVerdict } from "@/worker/verdict-gate.ts";
import { INSIDE, ourWords } from "@/backend/our-words.ts";
import { githubWords } from "@/core/scm/note.ts";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const human = (reason: string): GateResult => ({ outcome: "human", reason: reason.slice(0, 200) });

/** Decided is the gate's answer on a review, what it was made from, and the head a merge is pinned to. */
export type Decided = Judged & { head: string };

/** decide is judge's answer, except that no merge stands against an objection under another name (#250). */
export async function decide(...asked: Parameters<typeof judge>): Promise<Decided | undefined> {
  const [deps, , reviewer, , young] = asked;
  const decided = await judge(...asked);
  if (decided?.decision.outcome !== "merge") return decided;
  try {
    if (!(await objectionElsewhere(deps.internal, reviewer))) return decided;
  } catch (error) {
    console.error("wboard verdict gate:", reviewer.id, errorText(error));
    if (young) return undefined;
  }
  const reason = "a newer review under another name of the repository objects, or could not be read";
  return { decision: human(reason), head: decided.head };
}

/**
 * judge asks the gate. A review stamped with `verdictRecord` is judged from its stored record (#326); an older one
 * from its verdict, and only at the head it read. It answers undefined to wait for a later tick.
 */
async function judge(
  deps: SyncDeps,
  settings: ReviewSettings,
  reviewer: RunRecord,
  reading: Reading,
  young: boolean,
): Promise<Decided | undefined> {
  const review = reviewer.review!;
  // A stamped review is not claimed until what its record is built from is kept, or a storage error loses it.
  const stamped = review.verdictRecord !== undefined;
  const state = stamped ? (await deps.internal.get(reviewer.id))?.review : undefined;
  const due = state?.verdictRecord === "due";
  if (young && stamped && (!state || (due && !state.firstRead))) return undefined;
  if ("error" in reading)
    return { decision: human(`wboard could not read the pull request: ${githubWords(reading.error)}`), head: "" };
  const { facts } = reading;
  if (!stamped) {
    if (facts.head !== review.head) return { decision: human("the pull request changed after its review"), head: "" };
    const decision = gate(review.verdict, facts, settings.policy);
    return { decision, head: facts.head, waiverId: facts.settlement?.waiverId ?? undefined };
  }
  try {
    const stored = { due: young && due, refusal: state?.recordRefusal };
    const judged = await judgeVerdict(deps, settings, reviewer, facts, stored);
    return judged && { ...judged, head: facts.head };
  } catch (error) {
    console.error("wboard verdict gate:", reviewer.id, errorText(error));
    return young
      ? undefined
      : { decision: human(`wboard could not check the verdict: ${ourWords(error, INSIDE)}`), head: "" };
  }
}
