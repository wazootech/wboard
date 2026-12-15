/**
 * MessageState is where a message is in its delivery (#102). `pushed` means a backend accepted it, `seen` that the
 * recipient read it, and `acknowledged` that the recipient answered for it. The last three are final.
 */
export type MessageState = "queued" | "pushed" | "seen" | "acknowledged" | "failed" | "expired";

/** AddressKind says what a message is to or from: a wboard session, a task, or a person by GitHub login. */
export type AddressKind = "session" | "task" | "person";

/** Address is a sender or recipient, such as the session `ws_1`, the task `acme/app#7`, or the person `ada`. */
export interface Address {
  kind: AddressKind;
  id: string;
}

/** Priority says how soon a message should reach its recipient; `urgent` asks for prompt delivery (#109). */
export type Priority = "normal" | "urgent";

/** MessageDraft is what a sender asks wboard to deliver. */
export interface MessageDraft {
  /** The sender, which the caller takes from registration, never from message text. */
  from: Address;
  to: Address;
  /** The sender's label for the message, such as `note`, `question`, or `handoff`. */
  kind: string;
  body: string;
  /** The ID of the message this answers. A reply joins that message's thread. */
  replyTo?: string;
  /** The thread to join. A new message without one or a replyTo starts its own thread. */
  thread?: string;
  priority?: Priority;
  /** When an undelivered message stops being worth delivering, in epoch milliseconds. */
  expiresAt?: number;
  /** Names one send: sending again with the same key from the same sender returns the first message. */
  idempotencyKey: string;
}

/** MessageRecord is one stored message and where its delivery stands. */
export interface MessageRecord extends MessageDraft {
  id: string;
  thread: string;
  priority: Priority;
  expiresAt: number;
  state: MessageState;
  /** How many times wboard pushed the message to the recipient's backend, retries included. */
  attempts: number;
  /** When the message first reached each state it has been in, in epoch milliseconds. */
  at: Partial<Record<MessageState, number>>;
  createdAt: number;
  updatedAt: number;
  /** Why the last move happened, such as a backend's error for `failed`. */
  reason?: string;
}

/** OPEN_STATES are the states a recipient's inbox shows by default. */
export const OPEN_STATES: readonly MessageState[] = ["queued", "pushed", "seen"];

/** FINAL_STATES are the states a message never leaves. */
export const FINAL_STATES: readonly MessageState[] = ["acknowledged", "failed", "expired"];

// A pushed message may go back to queued when its backend refused it, to be retried. Only undelivered messages expire.
const NEXT: Record<MessageState, readonly MessageState[]> = {
  queued: ["pushed", "seen", "acknowledged", "failed", "expired"],
  pushed: ["queued", "seen", "acknowledged", "failed", "expired"],
  seen: ["acknowledged"],
  acknowledged: [],
  failed: [],
  expired: [],
};

/** canMove says whether a message may move from one delivery state to another. */
export const canMove = (from: MessageState, to: MessageState): boolean => NEXT[from].includes(to);

/** isMessageState says whether a value names a delivery state. */
export const isMessageState = (value: unknown): value is MessageState =>
  typeof value === "string" && Object.hasOwn(NEXT, value);

/** addressKey writes an address as `<kind>:<id>`, the form the store indexes and the inbox route takes. */
export const addressKey = (address: Address): string => `${address.kind}:${address.id}`;

const KINDS = new Set<string>(["session", "task", "person"]);

/** isAddress says whether a value is an Address. */
export const isAddress = (value: unknown): value is Address => {
  const address = (value ?? {}) as Partial<Address>;
  return typeof address.kind === "string" && KINDS.has(address.kind) && typeof address.id === "string" && !!address.id;
};

/** parseAddress reads `<kind>:<id>`, or returns undefined. */
export function parseAddress(text: string): Address | undefined {
  const at = text.indexOf(":");
  const address = { kind: text.slice(0, at), id: text.slice(at + 1) };
  return at > 0 && isAddress(address) ? address : undefined;
}
