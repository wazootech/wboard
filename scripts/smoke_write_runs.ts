import type { Miniflare } from "miniflare";
import { grantDelegation } from "./smoke_delegation.ts";

const BASE = "https://presence.internal/internal";
const TASK = "acme/app#11";
const ID = "dlg_write_runs";
const RACERS = 5;

/**
 * driveWriteRuns checks the write-run maximum (#299) in a real SQLite Durable Object. It reserves and ends two runs,
 * races reservations for the third slot (one wins; the live holder refuses the rest), ends that run, then races more at
 * the maximum: all are refused, no row is added, and the delegation is parked on `write-runs`.
 */
export async function driveWriteRuns(mf: Miniflare, secret: string): Promise<void> {
  const namespace = await mf.getDurableObjectNamespace("PRESENCE");
  const stub = namespace.get(namespace.idFromName("acme"));
  await grantDelegation(stub, secret, ID, TASK);
  const reserve = async (name: string) => {
    const run = {
      id: `ws_wr_${name}`,
      task: TASK,
      userId: 7,
      adapter: "fake",
      kind: "cloud",
      payer: "org",
      delegation: ID,
      nativeId: "",
      state: "starting",
      budgetCents: 1,
      intentKey: `wr-${name}`,
      startedAt: Date.now(),
      heartbeatAt: Date.now(),
    };
    return (await stub.fetch(`${BASE}/sessions/reserve`, { method: "POST", body: JSON.stringify(run) })).status;
  };
  const end = async (name: string) => {
    const body = JSON.stringify({ move: { state: "completed", endedBy: "adapter" } });
    const done = await stub.fetch(`${BASE}/sessions/ws_wr_${name}`, { method: "PATCH", body });
    if (done.status !== 200) throw new Error(`ending run ${name} got HTTP ${done.status}`);
  };
  const rows = async () => {
    const spend = await stub.fetch(`${BASE}/sessions/?spend=${ID}`);
    return ((await spend.json()) as { writeRuns: number }).writeRuns;
  };
  for (const name of ["a", "b"]) {
    if ((await reserve(name)) !== 201) throw new Error(`reserving write run ${name} was not 201`);
    await end(name);
  }
  const race = (tag: string) => Promise.all(Array.from({ length: RACERS }, (_, n) => reserve(`${tag}${n}`)));
  const third = await race("c");
  if (third.filter((s) => s === 201).length !== 1 || third.filter((s) => s === 409).length !== RACERS - 1)
    throw new Error(`racing for the third slot got ${third.join(",")}, not one 201 and the rest 409`);
  await end(`c${third.indexOf(201)}`);
  const full = await race("d");
  if (full.some((s) => s !== 403)) throw new Error(`racing at the maximum got ${full.join(",")}, not all 403`);
  if ((await rows()) !== 3) throw new Error(`the refusals changed the write-run count to ${await rows()}`);
  const parked = (await (await stub.fetch(`${BASE}/delegations/${ID}`)).json()) as {
    status: string;
    parked?: { binding: string };
  };
  if (parked.status !== "parked" || parked.parked?.binding !== "write-runs")
    throw new Error(`the delegation is ${parked.status}, not parked on write-runs`);
}
