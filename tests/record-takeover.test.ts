import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { GITHUB } from "@/core/scm/github.ts";
import { authoredPathsHash, contentHashOf } from "@/core/seal/hash.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import { EventLog } from "@/worker/event-log.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import { keepRunRepository } from "@/worker/repository-runs.ts";
import { createRunTables, saveRun } from "@/worker/run-tables.ts";
import { SealEvents } from "@/worker/seal-events.ts";
import { SealStore } from "@/worker/seal-store.ts";
import { referredVerdict } from "@/worker/verdict-refs.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { session } from "./fixtures/run-world.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";
import { record } from "./verdict-fixture.ts";

afterEach(() => mock.restore());

/** world is run_1 of repository 1, then called `acme/app`, and what happens to that name afterwards. */
function world() {
  spyOn(console, "warn").mockImplementation(() => {});
  const sql = memorySql();
  const repos = new RepositoryRegistry(sql, () => 100);
  let at = 0;
  const seen = (id: string, name: string) =>
    repos.record({
      provider: GITHUB,
      id,
      name,
      askedName: name,
      runId: `other_${++at}`,
      readAt: at * 10,
      providerCreatedAt: 1,
    });
  const mine = seen("1", "acme/app");
  const run = session({ id: "run_1", delegation: "dlg_seeded", state: "completed", endedAt: 1 });
  createRunTables(sql);
  saveRun(sql, run, true);
  keepRunRepository(sql, "run_1", { repo: mine.repo, askedName: "acme/app", at: 1 });
  const store = new SealStore(sql, new SealEvents(new EventLog(sql, () => "acme")), () => 0);
  let n = 0;
  /** capture seals run_1, forced after the first as a person's recapture is, and gives the scope's reference. */
  const capture = () => {
    const one = scope({ repository: "acme/app", authoredPathsHash: authoredPathsHash(["a.ts"]) });
    const made = seal({ id: `seal_${++n}`, org: "acme", delegationId: "dlg_seeded", scopes: [one], capturedAt: n });
    const stored: CheckpointSeal = store.capture({ ...made, contentHash: contentHashOf(made) }, n > 1);
    return stored.scopes[0]!.repositoryRef;
  };
  const verdict = () => {
    const given = record({ workItem: "acme/app#7", pullRequest: "acme/app#9", authorRunId: "run_1" as never });
    const { workItemRef, changeRef } = referredVerdict(sql, given);
    return [workItemRef?.repo, changeRef?.repo];
  };
  const happens = {
    nothing: () => {},
    "renamed, the name free": () => seen("1", "acme/web"),
    "renamed, and another took the name": () => {
      seen("1", "acme/web");
      seen("2", "acme/APP");
    },
    "another had the name and it was taken back": () => {
      seen("1", "acme/web");
      seen("2", "acme/app");
      seen("2", "acme/other");
      seen("1", "acme/app");
    },
  };
  return { mine, capture, verdict, happens };
}

const KEPT = ["nothing", "renamed, the name free", "another had the name and it was taken back"] as const;
const TAKEN = "renamed, and another took the name";

describe("a name another repository has taken (#250)", () => {
  test.each(KEPT)("%s: a seal, its recapture and a verdict keep the run's repository", (what) => {
    const w = world();
    w.happens[what]();
    expect(w.capture()).toEqual(w.mine);
    expect(w.capture()).toEqual(w.mine);
    expect(w.verdict()).toEqual([w.mine, w.mine]);
  });

  test("before the first seal or a verdict, they are written without a reference, never with the other's", () => {
    const w = world();
    w.happens[TAKEN]();
    expect(w.capture()).toBeUndefined();
    expect(w.verdict()).toEqual([undefined, undefined]);
  });

  test("before a recapture, the new seal drops the replaced one's reference, and is not refused", () => {
    const w = world();
    expect(w.capture()).toEqual(w.mine);
    w.happens[TAKEN]();
    expect(w.capture()).toBeUndefined();
    expect(w.capture()).toBeUndefined();
  });
});
