import { bindingKey, storableRepoRefProblem, workItemRefProblem } from "@/core/scm/check.ts";
import { recordItemProblem } from "@/core/scm/record-ref.ts";
import type { BindingRef, WorkItemRef } from "@/core/scm/types.ts";

/**
 * ItemFields is a WorkItemRef as an event's subject holds it (#250): four fields, each under the log's cap by itself,
 * all present or all absent. `repo_id` is the identity.
 */
export interface ItemFields {
  repo_id: string;
  /** The `bindingKey` of the binding the repository was seen through. */
  repo_binding: string;
  item_kind: string;
  item_id: string;
}

/** ITEM_KEYS are the subject keys of ItemFields. */
export const ITEM_KEYS = ["repo_id", "repo_binding", "item_kind", "item_id"] as const;

/** itemFields is what an event's subject adds for the reference a record holds: nothing when it holds none. */
export function itemFields(ref: WorkItemRef | undefined): Partial<ItemFields> {
  if (ref === undefined) return {};
  const problem = workItemRefProblem(ref) ?? storableRepoRefProblem(ref.repo);
  if (problem) throw new Error(problem);
  const { repo, kind, id } = ref;
  return { repo_id: repo.repo, repo_binding: bindingKey(repo.binding), item_kind: kind, item_id: id };
}

/** pickItemFields copies whichever of the four a subject has, so that a copy drops none. */
export function pickItemFields(subject: object): Partial<ItemFields> {
  const held = subject as Partial<ItemFields>;
  return Object.fromEntries(ITEM_KEYS.filter((key) => key in held).map((key) => [key, held[key]]));
}

function bindingOf(key: string): BindingRef | undefined {
  try {
    const [kind, instance, id] = JSON.parse(key) as string[];
    const binding = { provider: { kind: kind!, instance: instance! }, id: id! };
    return bindingKey(binding) === key ? binding : undefined;
  } catch {
    return undefined;
  }
}

/** itemFromFields reads a subject's fields back to the reference, or undefined when it does not hold a whole one. */
export function itemFromFields(subject: object): WorkItemRef | undefined {
  const fields = subject as ItemFields;
  const binding = bindingOf(fields.repo_binding);
  if (!binding) return undefined;
  const repo = { repo: fields.repo_id as WorkItemRef["repo"]["repo"], binding };
  const ref = { repo, kind: fields.item_kind as WorkItemRef["kind"], id: fields.item_id };
  return workItemRefProblem(ref) ? undefined : ref;
}

/** subjectItemProblem refuses a subject's reference fields that are not a whole reference to the item it names. */
export function subjectItemProblem(subject: object, name: string | null): string | undefined {
  if (!ITEM_KEYS.some((key) => key in subject)) return undefined;
  const ref = itemFromFields(subject);
  if (!ref) return `a work item reference is all of ${ITEM_KEYS.join(", ")}`;
  return name === null ? "a work item reference needs a work item beside it" : recordItemProblem(ref, name);
}
