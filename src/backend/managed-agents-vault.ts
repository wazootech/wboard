import type Anthropic from "@anthropic-ai/sdk";
import type { StartSpec } from "@/backend/contract.ts";

type Beta = Anthropic["beta"];

/** GH_TOKEN is the variable `gh` reads. The sandbox sees a placeholder; the token is added at egress (#101). */
const GH_TOKEN = "GH_TOKEN";

/**
 * createSessionVault makes one session's vault: the pilot's GitHub token for `gh`, sent only to api.github.com, and the
 * session's wboard token as a Bearer credential for the wboard MCP server (#131), each only when the spec has it.
 */
export async function createSessionVault(beta: Beta, spec: StartSpec): Promise<string> {
  const vault = await beta.vaults.create({ display_name: `wboard ${spec.task}`, metadata: { wboard_task: spec.task } });
  if (spec.github) {
    await beta.vaults.credentials.create(vault.id, {
      display_name: "GitHub token for gh",
      auth: {
        type: "environment_variable",
        secret_name: GH_TOKEN,
        secret_value: spec.github.token,
        networking: { type: "limited", allowed_hosts: ["api.github.com"] },
        injection_location: { header: true },
      },
    });
  }
  if (spec.tools) {
    await beta.vaults.credentials.create(vault.id, {
      display_name: "wboard session token",
      auth: { type: "static_bearer", token: spec.tools.token, mcp_server_url: spec.tools.url },
    });
  }
  return vault.id;
}

/** rotateVaultGitHub gives every GitHub credential in these vaults a fresh token, and leaves other credentials alone. */
export async function rotateVaultGitHub(beta: Beta, vaultIds: readonly string[], token: string): Promise<void> {
  for (const vault of vaultIds) {
    for await (const credential of beta.vaults.credentials.list(vault)) {
      if (credential.auth.type !== "environment_variable") continue;
      const auth = { type: "environment_variable" as const, secret_value: token };
      await beta.vaults.credentials.update(credential.id, { vault_id: vault, auth });
    }
  }
}
