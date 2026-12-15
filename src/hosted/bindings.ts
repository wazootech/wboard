import type { ScopeBindings } from "@/backend/binding.ts";
import { BINDINGS_PATH } from "@/worker/bindings.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";

/** BindingStore reads and writes the bindings of one scope in an org's PresenceObject. */
export interface BindingStore {
  /** read answers undefined for a scope that has never been written. */
  read(): Promise<ScopeBindings | undefined>;
  /** create stores `doc` only if the scope is still empty, and answers what is stored. */
  create(doc: ScopeBindings): Promise<ScopeBindings>;
  write(doc: ScopeBindings): Promise<void>;
}

/** bindingStore is the store of one scope: the org's, or a person's by GitHub account ID. */
export function bindingStore(org: string, presence: PresenceStub, scope: "org" | number): BindingStore {
  const call = async (method: string, doc?: ScopeBindings) => {
    const body = doc && JSON.stringify(doc);
    const request = new Request(`https://presence.internal${BINDINGS_PATH}${scope}`, { method, body });
    request.headers.set(ORG_HEADER, org);
    const response = await presence.fetch(request);
    if (!response.ok && response.status !== 404) throw new Error(`bindings ${method} failed: HTTP ${response.status}`);
    return response;
  };
  return {
    async read() {
      const response = await call("GET");
      return response.status === 404 ? undefined : ((await response.json()) as ScopeBindings);
    },
    create: async (doc) => (await (await call("POST", doc)).json()) as ScopeBindings,
    write: async (doc) => void (await call("PUT", doc)),
  };
}
