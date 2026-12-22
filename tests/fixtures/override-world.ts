import { expect } from "bun:test";
import type { GateOutcome } from "@/backend/review-policy/gate.ts";
import { dashboard } from "@/hosted/dashboard.ts";
import { EventLog } from "@/worker/event-log.ts";
import { internalFor } from "@/worker/internal.ts";
import { profileFor } from "@/worker/profile.ts";
import { createVerdictTables } from "@/worker/verdict-rows.ts";
import { BOARD, CSRF, HEAD, waiverWorld, type Options } from "./waiver-world.ts";

export const PULL = "https://github.com/acme/app/pull/5";

/** Shown is the parts of the override routes' JSON the tests read. */
export interface Shown {
  error: string;
  decisionSeq: number;
  headSha: string;
  patchIdentity: string;
  overrides: { by: string; applies: boolean; headSha: string; yours: boolean }[];
  seq: number;
  by: string;
  unreviewedHead: boolean | "unknown";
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
export async function overrideWorld(
  outcome: GateOutcome | "undecided" = "human",
  options: Options = {},
  /** verdicts are stored verdict records: the head each is about, and the run that gave it, this one by default. */
  verdicts: { headSha: string; runId?: string; patchIdentity?: string }[] = [],
  /** decided is what the gate's action says besides its outcome. */
  decided: {
    verdictId?: string;
    reason?: string;
    noObjection?: boolean;
    ask?: { code: string; question: string };
  } = {},
) {
  const review = { pullRequest: PULL, round: 1, writer: "ws_0", head: HEAD, verdict: "human" as const };
  const w = await waiverWorld({ ...options, run: { done: undefined, review, ...options.run } });
  const internal = internalFor("acme", w.object);
  if (outcome !== "undecided") {
    createVerdictTables(w.sql);
    const columns = "id, content_hash, work_item, pull_request, recorded_at, detail";
    verdicts.forEach(({ headSha, patchIdentity, runId = w.record.id }, i) => {
      const detail = JSON.stringify({ id: `vd_${i}`, headSha, patchIdentity, verifier: { runId } });
      const insert = `INSERT INTO verdicts (${columns}) VALUES (?, ?, ?, ?, 0, ?)`;
      w.sql.exec(insert, `vd_${i}`, `h${i}`, w.record.task, PULL, detail);
    });
    const act = { claim: "claim-1", outcome, reason: "the reviewer asks for a person", at: Date.now(), ...decided };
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
  /** post asks the object to record directly, as only the Worker can. */
  const post = async (over: object = {}) => {
    const state = (await send("gate-override")).body;
    const headers = { "x-wboard-org": "acme" };
    const body = JSON.stringify(said(state, { userId: 42, ...over }));
    const url = `https://presence.internal/internal/overrides/${w.record.id}`;
    const response = await w.object.fetch(new Request(url, { method: "POST", headers, body }));
    return { status: response.status, body: (await response.json()) as Shown };
  };
  return { ...w, internal, log, events, send, person, post };
}

type World = Awaited<ReturnType<typeof overrideWorld>>;

/** refused checks that both routes answer `status` and that nothing was recorded. */
export async function refused(w: World, status: number, says: string, run?: string) {
  for (const verb of ["gate-override", "override-gate"] as const) {
    const got = await w.send(verb, { run, body: verb === "override-gate" ? said({}) : undefined });
    expect(got.status).toBe(status);
    expect(got.body.error).toContain(says);
  }
  expect(w.events()).toEqual([]);
}
