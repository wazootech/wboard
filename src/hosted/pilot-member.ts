import type { StillMember } from "@/presence/auth.ts";
import { orUnavailable } from "@/presence/unavailable.ts";
import type { SessionClaim } from "@/worker/session-token.ts";

/**
 * refusePilot answers a run token's request when its pilot is no longer in the org (403) or GitHub did not say (503),
 * and returns undefined when the request may go on. Without `stillMember` (no GitHub App) nothing can ask, so the
 * token works until its run ends or it expires.
 */
export async function refusePilot(
  org: string,
  { login, userId }: SessionClaim,
  stillMember?: StillMember,
): Promise<Response | undefined> {
  try {
    if (!stillMember || (await stillMember(org, { login, userId }))) return undefined;
  } catch (error) {
    return orUnavailable(error);
  }
  return Response.json({ error: `${login} is no longer a member of the ${org} GitHub org` }, { status: 403 });
}
