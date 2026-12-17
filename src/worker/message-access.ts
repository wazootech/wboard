import type { Profile, ProfileId } from "@/core/profile.ts";
import { PROFILE_PATH } from "@/worker/profile.ts";
import { type Address, addressKey, type MessageRecord, type MessageState } from "@/core/message.ts";
import { MESSAGES_PATH } from "@/worker/messages-route.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";

const BASE = "https://presence.internal";

/** MessageAccess is the Worker's typed access to one org's message store, for delivering messages to backends. */
export interface MessageAccess {
  /** inbox lists the open messages to any of these addresses, urgent first, then oldest first. */
  inbox(to: Address[]): Promise<MessageRecord[]>;
  /** move takes a message to a new state. It returns the message as it now stands, or undefined when refused. */
  move(id: string, state: MessageState, reason?: string): Promise<MessageRecord | undefined>;
  /** profile finds the profile of a GitHub account ID or a profile ID, or undefined when this org never minted it. */
  profile(by: number | ProfileId): Promise<Profile | undefined>;
}

/** messagesFor returns the Worker's access to one org's messages in its PresenceObject. */
export function messagesFor(org: string, presence: PresenceStub): MessageAccess {
  const fetchPath = async (method: string, path: string, body?: unknown) => {
    const request = new Request(`${BASE}${path}`, {
      method,
      body: body === undefined ? null : JSON.stringify(body),
    });
    request.headers.set(ORG_HEADER, org);
    const response = await presence.fetch(request);
    if (response.status >= 500) throw new Error(`${method} ${path}: HTTP ${response.status}`);
    return response;
  };
  const call = (method: string, path: string, body?: unknown) => fetchPath(method, `${MESSAGES_PATH}${path}`, body);
  return {
    async profile(by) {
      const response = await fetchPath("GET", `${PROFILE_PATH}${encodeURIComponent(String(by))}`);
      return response.ok ? ((await response.json()) as Profile) : undefined;
    },
    async inbox(to) {
      if (to.length === 0) return [];
      const query = to.map((address) => `to=${encodeURIComponent(addressKey(address))}`).join("&");
      return (await (await call("GET", `?${query}`)).json()) as MessageRecord[];
    },
    async move(id, state, reason) {
      const response = await call("PATCH", encodeURIComponent(id), { state, ...(reason && { reason }) });
      return response.ok ? ((await response.json()) as MessageRecord) : undefined;
    },
  };
}
