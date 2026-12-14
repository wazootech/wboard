import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";
import { CODES_PATH } from "@/worker/codes.ts";

/** SpendCode marks an authorization code spent in an org, by digest, and says whether this was its first use. */
export type SpendCode = (org: string, digest: string, until: number) => Promise<boolean>;

/** codeSpender spends codes in each org's PresenceObject. It fails closed: an error counts as already spent. */
export function codeSpender(presence: (org: string) => PresenceStub): SpendCode {
  return async (org, digest, until) => {
    const url = `https://presence.internal${CODES_PATH}${encodeURIComponent(digest)}?until=${until}`;
    const request = new Request(url, { method: "PUT" });
    request.headers.set(ORG_HEADER, org);
    const response = await presence(org).fetch(request);
    return response.status === 204;
  };
}
