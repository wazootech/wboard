import { seal, unseal } from "@/hosted/crypto.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";
import { LOGIN_HEADER, VAULT_PATH } from "@/worker/vault.ts";

/** Vault keeps one person's secrets, such as their Anthropic key, sealed in the org's PresenceObject. */
export interface Vault {
  get(kind: string): Promise<string | undefined>;
  put(kind: string, value: string): Promise<void>;
  remove(kind: string): Promise<void>;
}

/** VaultDeps is where one person's vault lives and the key that seals it. */
export interface VaultDeps {
  org: string;
  /** userId is the GitHub account ID. A login can be renamed and claimed by someone else; an ID cannot. */
  userId: number;
  /** login is the verified signed-in login, which the object uses only to mint the person's profile the first time. */
  login: string;
  presence: PresenceStub;
  /** key is derived from SESSION_SECRET for credentials only, so changing that secret makes stored values unreadable. */
  key: CryptoKey;
}

interface Sealed {
  userId: number;
  kind: string;
  value: string;
}

/** personVault returns the vault of one signed-in person. A value sealed for someone else never reads back. */
export function personVault(deps: VaultDeps): Vault {
  const { userId } = deps;
  const call = async (kind: string, method: string, body?: string) => {
    const url = `https://presence.internal${VAULT_PATH}${encodeURIComponent(kind)}/${userId}`;
    const request = new Request(url, { method, body });
    request.headers.set(ORG_HEADER, deps.org);
    request.headers.set(LOGIN_HEADER, deps.login);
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
      return open?.userId === userId && open.kind === kind ? open.value : undefined;
    },
    async put(kind, value) {
      await call(kind, "PUT", await seal(deps.key, { userId, kind, value } satisfies Sealed));
    },
    async remove(kind) {
      await call(kind, "DELETE");
    },
  };
}
