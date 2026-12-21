import { expect, test } from "bun:test";
import { cloudStart } from "@/hosted/cloud-start.ts";
import { cloudStartWithTerms, cloudTerms } from "@/hosted/cloud-terms.ts";
import { askingOwner } from "@/hosted/org-role.ts";
import type { StartGrantRequest } from "@/worker/start-grant.ts";
import { startWorld } from "./fixtures/start-world.ts";

const TASK = "acme/app#7";
const MODEL = "claude-sonnet-5-5";
const GRACE = { userId: 43, login: "grace" };
const REASON = "only the delegator or an org owner may supersede a delegation";

/** delegated is a world where ada holds the work item's open delegation and no run is live. */
async function delegated() {
  const w = startWorld();
  await cloudStart(w.deps, TASK, MODEL);
  const move = { state: "failed", endedBy: "adapter", reason: "test" } as const;
  w.store.update(w.store.forTask(TASK)[0]!.id, { move });
  w.now.at += 120_000;
  return { w, old: w.delegations.forTask(TASK)[0]! };
}

const request = (supersedes: string) => ({ runner: "cloud", task: TASK, harness: MODEL, supersedes });

test("another member is refused, and the old delegation stays open", async () => {
  const { w, old } = await delegated();
  Object.assign(w.deps.session, GRACE);
  await expect(cloudStartWithTerms(w.deps, undefined, request(old.id))).rejects.toThrow(REASON);
  expect(w.delegations.forTask(TASK).map((d) => d.status)).toEqual(["granted"]);
  expect(w.store.forTask(TASK)).toHaveLength(1);
});

test("a preview is refused for another member", async () => {
  const { w, old } = await delegated();
  Object.assign(w.deps.session, GRACE);
  expect(await cloudTerms(w.deps, undefined, request(old.id))).toEqual({ fix: REASON });
});

test("an org owner may supersede", async () => {
  const { w, old } = await delegated();
  Object.assign(w.deps.session, GRACE);
  w.deps.internal = askingOwner(w.deps.internal, async () => true);
  await cloudStart(w.deps, TASK, MODEL, "org", undefined, { supersedes: old.id });
  expect(w.delegations.get(old.id)?.status).toBe("superseded");
});

test("the delegator may supersede", async () => {
  const { w, old } = await delegated();
  await cloudStart(w.deps, TASK, MODEL, "org", undefined, { supersedes: old.id });
  expect(w.delegations.get(old.id)?.status).toBe("superseded");
});

test("askingOwner overwrites a caller's flag, and asks GitHub only to supersede", async () => {
  const sent: StartGrantRequest[] = [];
  let asked = 0;
  const { deps } = startWorld();
  deps.internal.start = async (r) => (sent.push(r), { kind: "refused", reason: "x" });
  const wrapped = askingOwner(deps.internal, async () => (asked++, false));
  const base = { owner: true } as StartGrantRequest;
  await wrapped.start(base);
  await wrapped.start({ ...base, supersedes: "dlg_1" });
  expect(sent.map((r) => r.owner)).toEqual([false, false]);
  expect(asked).toBe(1);
});
