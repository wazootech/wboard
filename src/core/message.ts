import type { ProfileId } from "@/core/profile.ts";
import type { RepoId } from "@/core/scm/types.ts";
/**
 * MessageState is where a message is in its delivery (#102). `pushed` means a backend accepted it, `seen` that the
 * recipient read it, and `acknowledged` that the recipient answered for it. The last three are final.
 */
export type MessageState = "queued" | "pushed" | "seen" | "acknowledged" | "failed" | "expired";

/** AddressKind says what a message is to or from: a wboard session, a task, or a person by profile ID. */
export type AddressKind = "session" | "task" | "person";

/** Address is a sender or recipient, such as the session `ws_1`, the task `acme/app#7`, or the person `prof_1f3c…`. */
export interface Address {
  kind: AddressKind;
  id: string;
  /** label is the login a person's profile last linked, set only when a message is shown; a display hint, never a key. */
  label?: string;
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

/**
 * Owner is one person who owned a side of a message: their profile ID. A number is a GitHub account ID stamped before
 * profiles (#222); the store rewrites it to the profile ID when that account first verifies.
 */
export type Owner = ProfileId | number;

/**
 * MessageOwners are the people who owned each side of a message when it was sent (#160): the sender, and for the
 * recipient the person, the session's owner, or the task's holders at that moment. They never change, so a lapsed
 * lease keeps its bodies and a later holder of the task or login does not inherit them.
 */
export interface MessageOwners {
  from: Owner[];
  to: Owner[];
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
  /** Why the last move happened, such as a backend's error for `failed`, at most REASON_MAX characters. */
  reason?: string;
  /**
   * The repository of the work item it is addressed to, when the item's holders proved one as it was sent (#250).
   * Absent otherwise, and on messages stored before.
   */
  toRepo?: RepoId;
  /** Who owned each side when it was sent. Messages stored before #160 have none, and their bodies fail closed. */
  owners?: MessageOwners;
}

/** KIND_MAX caps a message's kind, which the board shows to everyone in the org. */
export const KIND_MAX = 40;

/** REASON_MAX caps a move's reason, which the board shows to everyone and may quote a backend's error. */
export const REASON_MAX = 120;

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

/** addressText writes an address for a reader: its key, and beside it the login its profile linked, when shown. */
export const addressText = (address: Address): string =>
  address.label === undefined ? addressKey(address) : `${addressKey(address)} (${address.label})`;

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
  const head = text.slice(0, at);
  // `run:<id>` names the same address as `session:<id>`, and the stored kind stays `session`.
  const address = { kind: head === "run" ? "session" : head, id: text.slice(at + 1) };
  return at > 0 && isAddress(address) ? address : undefined;
}

/** HUMAN_KIND labels a message a person sent from a board card (#161). Only that path may use it; see isHumanKind. */
export const HUMAN_KIND = "human";

/** isHumanKind says whether a kind claims the human label, ignoring case and surrounding space, so it cannot be dodged. */
export const isHumanKind = (kind: string): boolean => kind.trim().toLowerCase() === HUMAN_KIND;
