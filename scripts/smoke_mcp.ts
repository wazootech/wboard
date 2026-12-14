/**
 * smoke_mcp.ts drives the hosted MCP connector through the Worker in Miniflare: the sign-in challenge, the resource
 * metadata, and a claim made with a connector token, landing in the org's PresenceObject as the token's person.
 */

import { deriveKey } from "@/hosted/crypto.ts";
import { mintToken } from "@/hosted/mcp-tokens.ts";
import { createPresenceClient } from "@/presence/client.ts";
import { HOSTED_BINDINGS } from "./smoke_hosted.ts";

function expect(ok: boolean, what: string): void {
  if (!ok) throw new Error(`mcp: ${what}`);
}

/** driveMcp uses the connector at `base`, the Worker's root URL without a trailing slash, for the org acme. */
export async function driveMcp(base: string): Promise<void> {
  const url = `${base}/acme/mcp`;
  const rpc = (body: object, headers: Record<string, string> = {}) =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const challenge = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize" });
  const meta = `${base}/.well-known/oauth-protected-resource/acme/mcp`;
  expect(challenge.status === 401, `unauthenticated got HTTP ${challenge.status}`);
  expect(challenge.headers.get("www-authenticate") === `Bearer resource_metadata="${meta}"`, "no resource_metadata");
  const doc = (await (await fetch(meta)).json()) as { resource?: string };
  expect(doc.resource === url, "the metadata names another resource");
  const key = await deriveKey(HOSTED_BINDINGS.SESSION_SECRET, "wboard mcp");
  const grant = { login: "ada", userId: 7, org: "acme", accessToken: "t-ada" };
  const { token } = await mintToken(key!, "access", grant, Date.now());
  const auth = { authorization: `Bearer ${token}` };
  const init = await rpc(
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "claude-code" } } },
    auth,
  );
  const session = init.headers.get("mcp-session-id") ?? "";
  expect(init.ok && session.startsWith("claude-code:claude:"), `initialize got HTTP ${init.status}`);
  const params = { name: "wboard_claim", arguments: { task: "acme/app#11", note: "smoke" } };
  const claim = await rpc(
    { jsonrpc: "2.0", id: 2, method: "tools/call", params },
    { ...auth, "mcp-session-id": session },
  );
  expect(JSON.stringify(await claim.json()).includes("claimed acme/app#11"), "the claim did not take");
  const records = await createPresenceClient(`${base}/acme`, "t-ada").list();
  const record = records.find((item) => item.task === "acme/app#11");
  expect(record?.login === "ada" && record.session === session, "the claim is not ada's");
  await createPresenceClient(`${base}/acme`, "t-ada").release("acme/app#11");
}
