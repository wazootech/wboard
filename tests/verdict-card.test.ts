import { expect, test } from "bun:test";
import type { CardReview } from "@/backend/review-policy/card.ts";
import type { Projected } from "@/core/log/inputs.ts";
import { cardRecord } from "@/core/verdict/card-record.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { handleRuns, RUNS_PATH } from "@/worker/runs-route.ts";
import { reviewed } from "./fixtures/review-acting.ts";
import { TASK } from "./fixtures/review-world.ts";

const SENTINEL = "SENTINEL-finding-text-xyz";

/** board reads the review route, joining each task's latest verdict from `stored` as the Worker does. */
async function board(r: Awaited<ReturnType<typeof reviewed>>, stored: VerdictRecord[], join = true) {
  const recordFor = (task: string, pull: string) => {
    const v = stored.find((s) => s.workItem === task && s.pullRequest === pull);
    return v && cardRecord(v, v.checkpointId === null);
  };
  const request = new Request(`https://presence.internal${RUNS_PATH}?reviews`);
  const response = await handleRuns(request, r.store, undefined, undefined, undefined, join ? recordFor : undefined);
  return ((await response.json()) as Projected<Record<string, CardReview>>).data[TASK];
}

async function world() {
  const r = await reviewed({}, undefined, undefined, { profile: "prof_ada" });
  const stored: VerdictRecord[] = [];
  Object.assign(r.deps.internal, {
    verdicts: async () => [...stored],
    appendVerdict: async (record: VerdictRecord) => void stored.push(record),
  });
  r.say("fake_2", "merge", SENTINEL, 50, null);
  await syncOrg(r.deps);
  return { r, stored };
}

test("the card carries the record's labels and no finding text", async () => {
  const { r, stored } = await world();
  const card = await board(r, stored);
  expect(card?.record).toMatchObject({ status: "pass_with_notes", advisory: false, notesUnknown: true });
  expect(card?.record?.provisional).toBe(stored[0]?.checkpointId === null);
  const { headSha: head, baseSha: base, patchIdentity: diff, definitionHash: definition } = stored[0]!;
  expect(card?.record?.bound).toEqual({ head, base, diff, definition });
  expect(JSON.stringify(card?.record)).not.toContain(SENTINEL);
});

test("a host verdict is advisory, and a cloud verdict is not", () => {
  const base = { id: "vrd_x", verifier: { placement: "local" }, evidence: [{ grade: 2 }], checks: [] };
  const local = cardRecord(base as unknown as VerdictRecord, false);
  const cloud = cardRecord({ ...base, verifier: { placement: "cloud" } } as unknown as VerdictRecord, false);
  expect([local.advisory, cloud.advisory]).toEqual([true, false]);
  expect(local.grade).toBe(2);
});

test("without a verdict record the legacy card is unchanged", async () => {
  const { r } = await world();
  const card = await board(r, [], false);
  expect(card).toBeDefined();
  expect("record" in (card ?? {})).toBe(false);
  expect(await board(r, [])).not.toHaveProperty("record");
});

test("the page words the labels", async () => {
  const page = await Bun.file("src/web/page.html").text();
  for (const text of ["same family, weaker", "evidence pending", "advisory: a person merges", "notes unknown"])
    expect(page).toContain(text);
});
