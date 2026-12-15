/**
 * smoke_mcp.ts drives the hosted MCP connector through the Worker in Miniflare as an MCP client would: the sign-in
 * challenge, discovery, registration, consent, GitHub sign-in against a fake GitHub, the token exchange, and a claim
 * that lands in the org's PresenceObject as the signed-in person.
 */

import { s256 } from "@/hosted/mcp-token-endpoint.ts";
import { createPresenceClient } from "@/presence/client.ts";

function expect(ok: boolean, what: string): void {
  if (!ok) throw new Error(`mcp: ${what}`);
}

const cookieOf = (response: Response) => response.headers.getSetCookie()[0]?.split(";")[0] ?? "";

/** signIn runs the OAuth flow an MCP client and its browser would, and returns the access token. */
async function signIn(base: string): Promise<string> {
  const server = (await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json()) as Record<
    string,
    string
  >;
  const redirect = "http://localhost:4567/callback";
  const body = JSON.stringify({ redirect_uris: [redirect], client_name: "smoke" });
  const registered = await fetch(server.registration_endpoint!, { method: "POST", body });
  const { client_id } = (await registered.json()) as { client_id: string };
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const query = new URLSearchParams({ response_type: "code", client_id, redirect_uri: redirect, state: "s" });
  query.set("code_challenge", await s256(verifier));
  query.set("code_challenge_method", "S256");
  query.set("resource", `${base}/acme/mcp`);
  const page = await fetch(`${server.authorization_endpoint}?${query}`);
  const state = /name="state" value="([^"]+)"/.exec(await page.text())?.[1] ?? "";
  const cookie = cookieOf(page);
  const headers = { cookie, "content-type": "application/x-www-form-urlencoded" };
  const allow = await fetch(`${base}/auth/mcp/allow`, {
    method: "POST",
    headers,
    body: `state=${state}`,
    redirect: "manual",
  });
  const github = new URL(allow.headers.get("location") ?? "").searchParams.get("state");
  const back = await fetch(`${base}/auth/callback?code=c&state=${github}`, { headers: { cookie }, redirect: "manual" });
  const code = new URL(back.headers.get("location") ?? "").searchParams.get("code") ?? "";
  expect(code.startsWith("wbm_"), `the callback returned no code (HTTP ${back.status})`);
  const grant = { grant_type: "authorization_code", code, client_id, redirect_uri: redirect, code_verifier: verifier };
  const tokens = await fetch(server.token_endpoint!, { method: "POST", body: new URLSearchParams(grant) });
  const { access_token } = (await tokens.json()) as { access_token?: string };
  expect(typeof access_token === "string", `the token exchange got HTTP ${tokens.status}`);
  return access_token!;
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
  const token = await signIn(base);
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
  const inboxParams = { name: "wboard_inbox", arguments: {} };
  const inbox = await rpc(
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: inboxParams },
    { ...auth, "mcp-session-id": session },
  );
  expect(JSON.stringify(await inbox.json()).includes("no messages waiting"), "the hosted inbox did not answer");
  const records = await createPresenceClient(`${base}/acme`, "t-ada").list();
  const record = records.find((item) => item.task === "acme/app#11");
  expect(record?.login === "ada" && record.session === session, "the claim is not ada's");
  await createPresenceClient(`${base}/acme`, "t-ada").release("acme/app#11");
}
