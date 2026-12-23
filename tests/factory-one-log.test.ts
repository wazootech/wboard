import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { verifyRange } from "@/core/log/verify.ts";
import { itemFields, itemFromFields } from "@/core/scm/event-ref.ts";
import { GITHUB } from "@/core/scm/github.ts";
import * as naming from "@/core/scm/naming.ts";
import type { WorkItemRef } from "@/core/scm/types.ts";
import { EventLog } from "@/worker/event-log.ts";
import { draft } from "./fixtures/event-draft.ts";
import { FORGE } from "./fixtures/fake-provider.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

afterEach(() => mock.restore());

/** write appends one event for each provider's item 7, both named acme/app#7. */
function write() {
  const log = new EventLog(memorySql(), () => "acme");
  const refs: WorkItemRef[] = [
    { repo: { repo: "repo_1f1f1f1f-1111-4222-8333-444444444444", binding: { provider: GITHUB, id: "101" } } },
    { repo: { repo: "repo_2f2f2f2f-1111-4222-8333-444444444444", binding: { provider: FORGE, id: "101" } } },
  ].map((ref) => ({ ...ref, kind: "issue", id: "7" }) as WorkItemRef);
  const append = (ref: WorkItemRef, i: number) => {
    const base = draft({}, `ws_${i}`);
    return log.append({ ...base, subject: { ...base.subject, ...itemFields(ref) } });
  };
  return { refs, append };
}

test("a provider wboard has no naming rule for cannot put a reference in the log", () => {
  const { refs, append } = write();
  expect(() => append(refs[1]!, 1)).toThrow("no rule for how forge names an item");
});

test("two providers' records share one event log: the same name and number never collide (#251)", () => {
  // The fixture provider brings its naming rule, as an adapter would. No shipped code registers a second one yet.
  const shipped = naming.providerRules;
  const rules = { namesItem: (name: string, id: string) => name.endsWith(`#${id}`), itemKind: () => "issue" as const };
  spyOn(naming, "providerRules").mockImplementation((provider) =>
    provider.kind === FORGE.kind ? { ...shipped(provider), ...rules } : shipped(provider),
  );
  const { refs, append } = write();
  const events = refs.map(append);
  expect(events.map((e) => e.subject.work_item)).toEqual(["acme/app#7", "acme/app#7"]);
  expect(events.map((e) => itemFromFields(e.subject))).toEqual(refs);
  expect(new Set(events.map((e) => `${e.subject.repo_id} ${e.subject.repo_binding}`)).size).toBe(2);
  expect(verifyRange(events, events[0]!.prev_hash).ok).toBe(true);
});
