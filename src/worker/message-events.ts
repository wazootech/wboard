import { bodyHash, newSalt } from "@/core/log/hash.ts";
import type { EventKind } from "@/core/log/enums.ts";
import type { Actor, EventDraft } from "@/core/log/types.ts";
import { PROFILE, RUN } from "@/core/log/values.ts";
import type { Address, MessageRecord } from "@/core/message.ts";
import type { EventLog } from "@/worker/event-log.ts";

/** MessageLog is what the message store tells the log, inside the transaction of the write it records. */
export interface MessageLog {
  /** atomically runs a store's write and its appends together, so a failed append rolls the write back. */
  atomically<T>(work: () => T): T;
  /** sent records a new message, committing to its body under the salt the store keeps beside it. */
  sent(message: MessageRecord, salt: string): void;
  /** acknowledged records that the recipient answered for a message. */
  acknowledged(message: MessageRecord): void;
}

/** quietMessageLog records nothing, for a store with no log. */
export const quietMessageLog: MessageLog = { atomically: (work) => work(), sent() {}, acknowledged() {} };

/** newMessageSalt is a fresh salt for one message's body hash. */
export const newMessageSalt = newSalt;

/** ref is an address as the log names it: a profile or run ID. A task or an older key has none, and is left out. */
const ref = (address: Address): string | undefined =>
  address.kind !== "task" && (PROFILE.test(address.id) || RUN.test(address.id)) ? address.id : undefined;

/** MessageEvents appends `message_sent` and `message_acknowledged` (#195). The body never enters the log, only its salted hash. */
export class MessageEvents implements MessageLog {
  constructor(private readonly log: EventLog) {}

  atomically<T>(work: () => T): T {
    return this.log.transactionSync(work);
  }

  /** actor is the address's side as an actor: a person is `human`, a session `agent_run` under its first known owner, else `system`. */
  private actor(address: Address, owners: readonly (string | number)[] = []): Actor {
    const owner = owners.find((id): id is string => typeof id === "string" && PROFILE.test(id));
    if (address.kind === "person") return { kind: "human", profile_id: ref(address) ?? null, agent_profile_id: null };
    const kind = address.kind === "session" ? "agent_run" : "system";
    return { kind, profile_id: kind === "system" ? null : (owner ?? null), agent_profile_id: null };
  }

  /** draft appends an event about a message, acting as `side`: the sender for a send, the recipient for an acknowledgement. */
  private draft(kind: EventKind, message: MessageRecord, side: Address, over: Partial<EventDraft> = {}): void {
    const owners = side === message.from ? message.owners?.from : message.owners?.to;
    const work_item = [message.from, message.to].find((address) => address.kind === "task")?.id.toLowerCase() ?? null;
    const actor = this.actor(side, owners);
    const none = { attempt_id: null, delegation_id: null, verdict_id: null, checkpoint_id: null };
    this.log.append({
      kind,
      actor,
      subject: {
        work_item,
        run_id: side.kind === "session" ? (ref(side) ?? null) : null,
        message_id: message.id,
        ...none,
        target_run_id: null,
        supersedes_seq: null,
      },
      terminal_code: null,
      failure_reason: null,
      activity: null,
      definition_hash: null,
      observed_at: message.updatedAt,
      detail: {},
      content_hashes: [],
      sensitive: null,
      ...over,
    });
  }

  sent(message: MessageRecord, salt: string): void {
    const { from, to, kind, priority } = message;
    const refs = { from: ref(from), to: ref(to) };
    const present = Object.entries(refs).filter((entry): entry is [string, string] => entry[1] !== undefined);
    const detail = { ...Object.fromEntries(present), message_kind: kind, priority };
    this.draft("message_sent", message, from, { detail, content_hashes: [bodyHash(salt, message.body)] });
  }

  acknowledged(message: MessageRecord): void {
    this.draft("message_acknowledged", message, message.to);
  }
}
