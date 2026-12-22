import { describe, expect, test } from "bun:test";
import { checkDraft } from "@/core/log/schema.ts";
import type { EventDraft } from "@/core/log/types.ts";
import { storableBindingProblem } from "@/core/scm/check.ts";
import { ITEM_KEYS, itemFields, itemFromFields } from "@/core/scm/event-ref.ts";
import { recordChangeProblem, recordItemProblem } from "@/core/scm/record-ref.ts";
import type { BindingRef, WorkItemRef } from "@/core/scm/types.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import { segmentMarker } from "@/worker/run-segment.ts";
import { draft } from "./fixtures/event-draft.ts";
import { CHANGE, ITEM, REPO } from "./fixtures/golden-records.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const bound = (kind: string, host: number, id: number): BindingRef => ({
  provider: { kind, instance: "h".repeat(host) },
  id: "a".repeat(id),
});
const at = (binding: BindingRef): WorkItemRef => ({ ...ITEM, repo: { ...REPO, binding } });
const event = (subject: object, work_item: string | null = "acme/app#7"): EventDraft => {
  const base = draft();
  return { ...base, subject: { ...base.subject, work_item, ...subject } };
};

describe("an event's work item reference (#250)", () => {
  test("is four fields that read back to the reference", () => {
    const fields = itemFields(ITEM);
    expect(fields).toEqual({
      repo_id: REPO.repo,
      repo_binding: '["github","github.com","812345678"]',
      item_kind: "issue",
      item_id: "7",
    });
    expect(itemFromFields(fields)).toEqual(ITEM);
    expect(() => checkDraft(event(fields))).not.toThrow();
    expect(itemFields(undefined)).toEqual({});
    expect(() => itemFields(at(bound("github", 10, 3)))).toThrow("a name as its binding ID");
  });

  test("is refused partial, malformed, or naming another item", () => {
    const fields = itemFields(ITEM);
    for (const key of ITEM_KEYS) {
      for (const value of [undefined, null, 7]) expect(() => checkDraft(event({ ...fields, [key]: value }))).toThrow();
      const { [key]: _gone, ...partial } = fields;
      expect(() => checkDraft(event(partial))).toThrow("is all of");
    }
    const spaced = { ...fields, repo_binding: ` ${fields.repo_binding}` };
    for (const bad of [spaced, { ...fields, repo_binding: "null" }, { ...fields, item_kind: "epic" }])
      expect(() => checkDraft(event(bad))).toThrow("is all of");
    const named = { ...fields, repo_binding: '["github","github.com","app"]' };
    expect(() => checkDraft(event(named))).toThrow("a name as its binding ID");
    expect(() => checkDraft(event(fields, "acme/app#8"))).toThrow("another item");
    expect(() => checkDraft(event(fields, null))).toThrow("needs a work item");
  });

  test("is copied whole into a segment marker", () => {
    const marker = segmentMarker(event(itemFields(ITEM)), 1, 2);
    expect(itemFromFields(marker.subject)).toEqual(ITEM);
    expect("repo_id" in segmentMarker(draft(), 1, 2).subject).toBe(false);
  });

  test("a binding whose key is over 200 characters is refused at first registration", () => {
    // ["kind","host","id"] is the three lengths and 10 more.
    for (const [host, id] of [
      [63, 64],
      [63, 121],
      [100, 84],
    ] as const) {
      const binding = bound("gitlab", host, id);
      expect(storableBindingProblem(binding, "x")).toBeUndefined();
      expect(itemFromFields(event(itemFields(at(binding))).subject)).toEqual(at(binding));
    }
    const long = bound("gitlab", 63, 122);
    const registry = new RepositoryRegistry(memorySql());
    expect(() => registry.identify(long, null)).toThrow("over 200 characters as a key");
    expect(registry.identify(bound("gitlab", 63, 121), null)).toStartWith("repo_");
  });

  test("a provider with no rule for item names is refused, never passed", () => {
    const repo = { ...REPO, binding: { provider: { kind: "gitlab", instance: "gitlab.com" }, id: "42" } };
    expect(recordItemProblem({ ...ITEM, repo }, "group/app#7")).toBe("wboard has no rule for how gitlab names an item");
    expect(recordChangeProblem({ ...CHANGE, repo }, "group/app!9")).toContain("no rule");
    expect(recordItemProblem(ITEM, "acme/app#7")).toBeUndefined();
  });
});
