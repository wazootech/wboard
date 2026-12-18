import { type DelegationView, viewOf } from "@/core/delegation/view.ts";
import type { DelegationId } from "@/core/delegation/types.ts";
import type { DelegationStore } from "@/worker/delegations.ts";
import type { SessionStore } from "@/worker/sessions.ts";

/** DelegationsRead is how the message API reads delegations: one by ID, or a work item's chain, with spend. */
export interface DelegationsRead {
  one(id: string): DelegationView | undefined;
  chain(task: string): DelegationView[];
}

/** delegationsRead reads delegations from the org's store, and each one's spend from its session registry. */
export function delegationsRead(delegations: () => DelegationStore, sessions: () => SessionStore): DelegationsRead {
  const view = (store: DelegationStore, id: string) => {
    const d = store.get(id);
    return d && viewOf(d, sessions().spendFor(d.id as DelegationId, d.effective.budgetCeilingCents.value));
  };
  return {
    one: (id) => view(delegations(), id),
    chain: (task) => {
      const store = delegations();
      return store.forTask(task).flatMap((d) => view(store, d.id) ?? []);
    },
  };
}

/** answerDelegations serves `GET /v1/delegations?id=` or `?task=`, oldest first. An unknown one is a 404. */
export function answerDelegations(url: URL, read: DelegationsRead): Response {
  const id = url.searchParams.get("id");
  const task = url.searchParams.get("task");
  if (id) {
    const one = read.one(id);
    return one ? Response.json([one]) : Response.json({ error: "no such delegation" }, { status: 404 });
  }
  if (task) return Response.json(read.chain(task.toLowerCase()));
  return Response.json({ error: "name a task or an id" }, { status: 400 });
}
