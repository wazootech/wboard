import type { OAuthApp } from "@/hosted/oauth.ts";
import { bearer, type StillMember } from "@/presence/auth.ts";
import { refusePilot } from "@/hosted/pilot-member.ts";
import { forwardAsSession } from "@/worker/as-session.ts";
import { isMessagesApi } from "@/worker/messages-api.ts";
import type { PresenceStub } from "@/worker/route.ts";
import { openSessionToken } from "@/worker/session-token.ts";

/** SessionApiDeps is what serving a session token's API calls needs. `app` is a string when sign-in is not set up. */
export interface SessionApiDeps {
  app: OAuthApp | string;
  presence: (org: string) => PresenceStub;
  now: () => number;
  /** stillMember checks the token's pilot (#96). It is unset without the GitHub App. */
  stillMember?: StillMember;
}

const refuse = (status: number, error: string) => Response.json({ error }, { status });

/**
 * serveSessionApi answers `/<org>/v1/...` for a request whose bearer is a session token. It opens the token, refuses
 * other orgs and a pilot who left the org, and passes only the message API (`/v1/messages...` and `/v1/runs`) on to the org's PresenceObject,
 * which checks the run registry before answering. The presence API, settings, the vault, and every other path
 * are refused, and the token itself never leaves this function.
 */
export async function serveSessionApi(
  org: string,
  request: Request,
  path: string,
  deps: SessionApiDeps,
): Promise<Response> {
  if (typeof deps.app === "string") return refuse(503, `not set up: ${deps.app}`);
  const claim = await openSessionToken(deps.app.sessionKey, bearer(request) ?? "", deps.now());
  if (!claim || claim.org !== org) return refuse(401, "the session token is invalid, expired, or for another org");
  if (!isMessagesApi(path)) return refuse(403, "a session token reaches only the message API");
  const refused = await refusePilot(org, claim, deps.stillMember);
  if (refused) return refused;
  const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.text();
  const { search } = new URL(request.url);
  return forwardAsSession(deps.presence(org), org, claim, path + search, { method: request.method, body });
}
