import type { GateOutcome } from "@/backend/review-policy/gate.ts";
import { dashboard } from "@/hosted/dashboard.ts";
import { EventLog } from "@/worker/event-log.ts";
import { internalFor } from "@/worker/internal.ts";
import { profileFor } from "@/worker/profile.ts";
import { BOARD, CSRF, HEAD, waiverWorld, type Options } from "./waiver-world.ts";

export const PULL = "https://github.com/acme/app/pull/5";

/** Shown is the parts of the override routes' JSON the tests read. */
export interface Shown {
  error: string;
  decisionSeq: number;
  headSha: string;
  patchIdentity: string;
  overrides: { by: string; applies: boolean; headSha: string }[];
  seq: number;
  by: string;
}

/** said is a POST body that repeats what a preview showed. */
export const said = ({ decisionSeq, headSha, patchIdentity }: Partial<Shown>, over: object = {}) => ({
  reasonCategory: "risk_accepted",
  why: "the finding is about dead code",
  decisionSeq,
  headSha,
  patchIdentity,
  ...over,
});

/** overrideWorld is waiverWorld's board with a review the gate has decided, logged by the real object. */
export async function overrideWorld(outcome: GateOutcome | "undecided" = "human", options: Options = {}) {
  const review = { pullRequest: PULL, round: 1, writer: "ws_0", head: HEAD, verdict: "human" as const };
  const w = await waiverWorld({ ...options, run: { done: undefined, review, ...options.run } });
  const internal = internalFor("acme", w.object);
  if (outcome !== "undecided") {
    const act = { claim: "claim-1", outcome, reason: "the reviewer asks for a person", at: Date.now() };
    await internal.update(w.record.id, { act: { ...act, stage: "acting" } });
    await internal.update(w.record.id, { act: { ...act, stage: "done" } });
  }
  const log = new EventLog(w.sql, () => "acme");
  const events = (kind = "gate_overridden") => log.range(0, 1000).filter((e) => e.kind === kind);
  /** send calls a route as the page does; a POST with no body previews first and repeats it. */
  const send = async (
    verb: "gate-override" | "override-gate",
    over: { headers?: Record<string, string>; body?: unknown; cookie?: string; run?: string } = {},
  ): Promise<{ status: number; body: Shown }> => {
    const post = verb === "override-gate";
    const headers = {
      cookie: over.cookie ?? (await w.cookie()),
      origin: BOARD,
      "content-type": "application/json",
      "x-wboard-token": CSRF,
      ...over.headers,
    };
    const shown = post && over.body === undefined ? (await send("gate-override", { run: over.run })).body : {};
    const path = `/api/runs/${over.run ?? w.record.id}/${verb}`;
    const body = post ? JSON.stringify(over.body ?? said(shown)) : undefined;
    const request = new Request(`${BOARD}${path}`, { method: post ? "POST" : "GET", headers, body });
    const response = await dashboard("acme", request, path, w.deps);
    return { status: response.status, body: (await response.json()) as Shown };
  };
  /** person mints a second person's profile. */
  const person = (userId: number) => {
    const store = {
      get: <T>(k: string) => w.kv.get(k) as T | undefined,
      put: (k: string, v: unknown) => void w.kv.set(k, v),
      delete: (k: string) => w.kv.delete(k),
      list: () => [],
    };
    return profileFor(store, { login: "grace", userId }).id;
  };
  return { ...w, internal, log, events, send, person };
}
