import { expect, test } from "bun:test";
import type { RunRecord } from "@/core/run.ts";
import { GITHUB } from "@/core/scm/github.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import { contentHashOf } from "@/core/seal/hash.ts";
import { type CardEvidence, evidenceOnCard } from "@/core/seal/view.ts";
import type { SealScope } from "@/core/seal/types.ts";
import { EventLog } from "@/worker/event-log.ts";
import { sealEvidence } from "@/worker/seal-route.ts";
import { seal } from "./fixtures/seal-fixtures.ts";
import { failedScope, waiverWorld } from "./fixtures/waiver-world.ts";

const ref = (repo: string, id: string): RepoRef => ({
  repo: `repo_00000000-0000-4000-8000-00000000000${repo}` as RepoRef["repo"],
  binding: { provider: { kind: GITHUB.kind, instance: GITHUB.instance }, id },
});
const held = ref("1", "1");
const scopeAs = (repositoryRef: RepoRef): SealScope => ({
  ...failedScope(),
  repositoryRef,
});

const own = (run: RunRecord) => ({
  runId: run.id,
  org: "acme",
  delegationId: run.delegation!,
});

async function world() {
  const made = (runId: string) =>
    seal({
      runId,
      org: "acme",
      capturedAt: Date.now(),
      scopes: [scopeAs(held)],
    });
  const w = await waiverWorld({
    seals: (runId) => [{ ...made(runId), contentHash: contentHashOf(made(runId)) }],
  });
  const call = (path: string, body: unknown) =>
    w.object.fetch(
      new Request(`https://presence.internal/internal/seals/${path}`, {
        method: "POST",
        headers: { "x-wboard-org": "acme" },
        body: JSON.stringify(body),
      }),
    );
  const recapture = (repositoryRef: RepoRef) => {
    const next = seal({
      ...own(w.record),
      id: "seal_2",
      capturedAt: Date.now(),
      scopes: [scopeAs(repositoryRef)],
    });
    return call("?force", { ...next, contentHash: contentHashOf(next) });
  };
  const ask = () =>
    call(`${w.record.id}/recapture`, {
      by: "prof_00000000-0000-4000-8000-000000000001",
    });
  const card = () => {
    const log = new EventLog(w.sql, () => "acme");
    const evidence = sealEvidence(w.state.storage as never, log)(w.record) as CardEvidence;
    return evidenceOnCard(evidence).line;
  };
  return { ...w, recapture, ask, card };
}

test("a recapture no retry can meet ends the request, shows why on the card, and leaves the waiver", async () => {
  const w = await world();
  expect((await w.ask()).status).toBe(200);
  expect((await w.recapture(ref("2", "2"))).status).toBe(409);
  expect(w.kv.has(`recapture:${w.record.id}`)).toBe(false);
  expect(w.card()).toContain("recapture refused: acme/app: its repository reference is not the replaced seal's");
  expect((await w.sign()).status).toBe(200);
  await w.ask();
  expect(w.card()).not.toContain("recapture refused");
});

test("the same repository through another binding is not refused", async () => {
  const w = await world();
  await w.ask();
  expect((await w.recapture(ref("1", "9"))).status).toBe(200);
  expect(w.kv.has(`recapture:${w.record.id}`)).toBe(false);
  expect(w.card()).not.toContain("recapture refused");
});

test("a refusal that may pass later keeps the request", async () => {
  const w = await world();
  await w.ask();
  const bad = seal({
    ...own(w.record),
    id: "seal_2",
    org: "other",
    scopes: [scopeAs(held)],
  });
  const answer = await w.object.fetch(
    new Request("https://presence.internal/internal/seals/?force", {
      method: "POST",
      headers: { "x-wboard-org": "acme" },
      body: JSON.stringify({ ...bad, contentHash: contentHashOf(bad) }),
    }),
  );
  expect(answer.status).toBe(409);
  expect(w.kv.has(`recapture:${w.record.id}`)).toBe(true);
});
