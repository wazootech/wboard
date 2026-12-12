import { seal, unseal } from "@/hosted/crypto.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";
import { VAULT_PATH } from "@/worker/vault.ts";

/** Vault keeps one person's secrets, such as their Anthropic key, sealed in the org's PresenceObject. */
export interface Vault {
  get(kind: string): Promise<string | undefined>;
  put(kind: string, value: string): Promise<void>;
  remove(kind: string): Promise<void>;
}

/** VaultDeps is where one person's vault lives and the key that seals it. */
export interface VaultDeps {
  org: string;
  login: string;
  presence: PresenceStub;
  /** key is derived from SESSION_SECRET for credentials only, so changing that secret forgets every stored value. */
  key: CryptoKey;
}

interface Sealed {
  login: string;
  kind: string;
  value: string;
}

/** personVault returns the vault of one signed-in person. A value sealed for someone else never reads back. */
export function personVault(deps: VaultDeps): Vault {
  const login = deps.login.toLowerCase();
  const call = async (kind: string, method: string, body?: string) => {
    const url = `https://presence.internal${VAULT_PATH}${encodeURIComponent(kind)}/${encodeURIComponent(login)}`;
    const request = new Request(url, { method, body });
    request.headers.set(ORG_HEADER, deps.org);
    const response = await deps.presence.fetch(request);
    if (!response.ok && response.status !== 404) throw new Error(`vault ${method} failed: HTTP ${response.status}`);
    return response;
  };
  return {
    async get(kind) {
      const response = await call(kind, "GET");
      if (response.status === 404) return undefined;
      const { sealed } = (await response.json()) as { sealed: string };
      const open = (await unseal(deps.key, sealed)) as Partial<Sealed> | undefined;
      return open?.login === login && open.kind === kind ? open.value : undefined;
    },
    async put(kind, value) {
      await call(kind, "PUT", await seal(deps.key, { login, kind, value } satisfies Sealed));
    },
    async remove(kind) {
      await call(kind, "DELETE");
    },
  };
}
