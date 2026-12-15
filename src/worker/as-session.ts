import type { Fetch } from "@/github/client.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";
import { AS_SESSION_PATH, CLAIM_HEADER, type Vouched } from "@/worker/session-access.ts";
import type { SessionClaim } from "@/worker/session-token.ts";

/** AsSessionInit is the part of a request that reaches the PresenceObject. Headers, and so the token, are dropped. */
export interface AsSessionInit {
  method: string;
  body?: RequestInit["body"];
}

/**
 * forwardAsSession sends a request to an org's PresenceObject as the session an opened token names. `path` is the
 * presence path, such as `/v1/messages` or `/check`, with any query.
 */
export function forwardAsSession(
  stub: PresenceStub,
  org: string,
  claim: SessionClaim,
  path: string,
  init: AsSessionInit,
): Promise<Response> {
  const vouched: Vouched = { session: claim.session, task: claim.task, login: claim.login };
  const request = new Request(`https://presence.internal${AS_SESSION_PATH}${path}`, {
    method: init.method,
    body: init.body ?? null,
    headers: { "content-type": "application/json" },
  });
  request.headers.set(ORG_HEADER, org);
  request.headers.set(CLAIM_HEADER, JSON.stringify(vouched));
  return stub.fetch(request);
}

/** sessionFetch is a Fetch whose every call reaches the PresenceObject as the session, for the presence clients. */
export const sessionFetch =
  (stub: PresenceStub, org: string, claim: SessionClaim): Fetch =>
  (input, init) => {
    const url = new URL(input);
    return forwardAsSession(stub, org, claim, url.pathname + url.search, {
      method: init.method ?? "GET",
      body: init.body,
    });
  };
