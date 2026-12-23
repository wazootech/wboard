import type { Config } from "@/config/types.ts";
import type { CloudBackend } from "@/hosted/board.ts";
import { boardConfig } from "@/hosted/board-config.ts";
import { bindingStore } from "@/hosted/bindings.ts";
import type { DashboardDeps } from "@/hosted/dashboard.ts";
import { allowedModels, modelsFor } from "@/hosted/models.ts";
import { isOrgOwner } from "@/hosted/org-role.ts";
import { PersonBindings } from "@/hosted/person-bindings.ts";
import type { Session } from "@/hosted/session.ts";
import type { SettingsDeps } from "@/hosted/settings.ts";
import { cloudReady } from "@/hosted/start-plan.ts";
import { personVault } from "@/hosted/vault.ts";
import { sessionTokenIssuer } from "@/worker/session-token.ts";

/**
 * cloudFor is the cloud backend for the board, when the Worker has one and an org key to pay for it. Its sessions get
 * this org's MCP server on this host, with tokens sealed by the session key (#131).
 */
export function cloudFor(
  deps: DashboardDeps,
  org: string,
  origin: string,
  sessionKey: CryptoKey,
): CloudBackend | undefined {
  const { cloudAdapter: adapter, anthropicKey: key } = deps;
  if (!adapter || !key || !cloudReady(adapter, key)) return undefined;
  const models = async (config: Config) => allowedModels(await modelsFor(key, deps.anthropic), config.models);
  return { adapter, models, tools: { url: `${origin}/${org}/mcp`, issue: sessionTokenIssuer(sessionKey, org) } };
}

/** settingsFor is what the key and model routes need for one signed-in member. */
export function settingsFor(org: string, session: Session, deps: DashboardDeps, key: CryptoKey): SettingsDeps {
  const { userId } = session;
  const presence = deps.presence(org);
  const vault = (id: number) => personVault({ org, userId: id, login: session.login, presence, key });
  const bindings =
    userId === undefined
      ? undefined
      : new PersonBindings({ org, userId, presence, vault: vault(userId), now: deps.now });
  const config = () => boardConfig(org, session.accessToken, deps.fetch);
  const { csrf, login } = session;
  const policy = {
    store: bindingStore(org, presence, "org"),
    isOwner: () => isOrgOwner(org, session.accessToken, deps.fetch),
    csrf,
    now: deps.now,
  };
  return {
    bindings,
    policy,
    checkIns: { org, presence },
    orgKey: deps.anthropicKey,
    cloud: cloudReady(deps.cloudAdapter, deps.anthropicKey),
    config,
    anthropic: deps.anthropic,
    csrf,
    login,
  };
}
