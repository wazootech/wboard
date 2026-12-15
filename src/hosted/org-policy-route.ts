import { parsePolicy, policyBindings, policyOf } from "@/backend/org-policy.ts";
import type { BindingStore } from "@/hosted/bindings.ts";
import { allowed } from "@/web/actions.ts";

/** OrgPolicyDeps is what the org policy route needs: the org's bindings, an owner check, and the page's CSRF token. */
export interface OrgPolicyDeps {
  store: BindingStore;
  /** isOwner asks GitHub whether the signed-in person owns the org. */
  isOwner: () => Promise<boolean>;
  csrf: string;
  now: () => number;
}

const json = (status: number, body: unknown) => Response.json(body, { status });

/**
 * orgPolicyRoute answers `/api/org-policy`: GET reads which payers the org offers and its default, and PUT replaces
 * them, from this page and for org owners only. The policy names payers, never a key.
 */
export async function orgPolicyRoute(request: Request, deps: OrgPolicyDeps): Promise<Response> {
  const read = async () => policyOf((await deps.store.read()) ?? { default: null, bindings: [] });
  if (request.method === "GET") return Response.json(await read());
  if (request.method !== "PUT") return json(405, { error: "method not allowed" });
  if (!allowed(request, deps.csrf)) return json(403, { error: "refused: not from this page" });
  if (!(await deps.isOwner())) return json(403, { error: "only org owners can change who pays" });
  const policy = parsePolicy(await request.json().catch(() => null));
  if (!policy) return json(400, { error: "offer org or personal, or both, with a default among them" });
  await deps.store.write(policyBindings(policy, deps.now()));
  return Response.json(await read());
}
