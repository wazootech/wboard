import {
  type Binding,
  KEY_BINDING,
  keyBinding,
  ORG_BINDING,
  orgPaidBinding,
  type ScopeBindings,
} from "@/backend/binding.ts";
import type { Payer } from "@/core/spend.ts";
import { type BindingStore, bindingStore } from "@/hosted/bindings.ts";
import type { Vault } from "@/hosted/vault.ts";
import type { PresenceStub } from "@/worker/route.ts";

/** PersonBindingsDeps is where one signed-in person's bindings and vault live. */
export interface PersonBindingsDeps {
  org: string;
  /** userId is the person's GitHub account ID, which scopes their bindings. */
  userId: number;
  presence: PresenceStub;
  vault: Vault;
  now: () => number;
}

// Before bindings, the model and whose key pays (#75) were vault entries of their own. Migration reads them once and
// leaves them in place, so a rollback still finds them.
const MODEL = "model";
const PAYER = "payer";

/**
 * PersonBindings is one person's backend bindings within an org. The first read migrates their old key, model, and
 * payer into bindings; later reads find the bindings and change nothing. No method returns a secret except ownKey,
 * which the Worker uses to pay and never sends to a browser.
 */
export class PersonBindings {
  private readonly own: BindingStore;
  private readonly org: BindingStore;

  constructor(private readonly deps: PersonBindingsDeps) {
    this.own = bindingStore(deps.org, deps.presence, deps.userId);
    this.org = bindingStore(deps.org, deps.presence, "org");
  }

  /** list reads the person's bindings, migrating their old settings the first time. */
  async list(): Promise<ScopeBindings> {
    return (await this.own.read()) ?? this.own.create(await this.migrated());
  }

  /** orgBindings reads the org's own bindings. */
  async orgBindings(): Promise<ScopeBindings> {
    return (await this.org.read()) ?? { default: null, bindings: [] };
  }

  private async migrated(): Promise<ScopeBindings> {
    const { vault, userId, now } = this.deps;
    const [key, saved, payer] = await Promise.all([vault.get(KEY_BINDING), vault.get(MODEL), vault.get(PAYER)]);
    const model = saved ?? null;
    const bindings = [orgPaidBinding(userId, model, now())];
    // The key was checked when it was connected, not now.
    if (key) bindings.unshift(keyBinding(userId, model, now(), { state: "unverified" }));
    return { default: payer === "org" ? ORG_BINDING : key ? KEY_BINDING : null, bindings };
  }

  /** payWith is whose key the person wants to pay: the org's when their default is the org's binding. */
  async payWith(): Promise<Payer> {
    return (await this.list()).default === ORG_BINDING ? "org" : "personal";
  }

  /** model is the person's preferred model, or null. */
  async model(): Promise<string | null> {
    return (await this.list()).bindings.find((binding) => binding.model)?.model ?? null;
  }

  /** ownKey reads the person's own key from the vault entry their key binding names. */
  async ownKey(): Promise<string | undefined> {
    const ref = (await this.list()).bindings.find((binding) => binding.id === KEY_BINDING)?.credentialRef;
    return ref ? this.deps.vault.get(ref) : undefined;
  }

  private async update(change: (doc: ScopeBindings, model: string | null) => void): Promise<void> {
    const doc = await this.list();
    change(doc, doc.bindings.find((binding) => binding.model)?.model ?? null);
    await this.own.write(doc);
  }

  private put(doc: ScopeBindings, binding: Binding): void {
    doc.bindings = [...doc.bindings.filter((other) => other.id !== binding.id), binding];
  }

  /** setModel saves the preferred model on each of the person's bindings, and in the old vault entry. */
  async setModel(model: string): Promise<void> {
    // Dual write, so a revert of #92 keeps the latest choice. Remove it once bindings are proven (#130).
    await this.deps.vault.put(MODEL, model);
    return this.update((doc) => {
      if (doc.bindings.length === 0) doc.bindings.push(orgPaidBinding(this.deps.userId, model, this.deps.now()));
      for (const binding of doc.bindings) binding.model = model;
    });
  }

  /** setPayWith makes the org's binding or the person's key binding their default, and saves the old vault entry. */
  async setPayWith(payer: Payer): Promise<void> {
    // Dual write, so a revert of #92 keeps the latest choice. Remove it once bindings are proven (#130).
    await this.deps.vault.put(PAYER, payer);
    return this.update((doc, model) => {
      const has = (id: string) => doc.bindings.some((binding) => binding.id === id);
      if (payer === "org" && !has(ORG_BINDING)) this.put(doc, orgPaidBinding(this.deps.userId, model, this.deps.now()));
      doc.default = payer === "org" ? ORG_BINDING : has(KEY_BINDING) ? KEY_BINDING : null;
    });
  }

  /** connect seals a checked key in the vault and points the person's key binding at it. */
  async connect(key: string): Promise<void> {
    await this.deps.vault.put(KEY_BINDING, key);
    const { userId, now } = this.deps;
    await this.update((doc, model) => {
      this.put(doc, keyBinding(userId, model, now(), { state: "verified", at: now() }));
      doc.default ??= KEY_BINDING;
    });
  }

  /** remove deletes a binding and, first, the vault secret it names. It answers false when there was none. */
  async remove(id: string): Promise<boolean> {
    const doc = await this.list();
    const found = doc.bindings.find((binding) => binding.id === id);
    if (!found) return false;
    if (found.credentialRef) await this.deps.vault.remove(found.credentialRef);
    doc.bindings = doc.bindings.filter((binding) => binding !== found);
    if (doc.default === id) doc.default = null;
    await this.own.write(doc);
    return true;
  }
}
