import { bodyHash } from "@/core/log/hash.ts";
import type { EventKind } from "@/core/log/enums.ts";
import type { Actor, EventDraft } from "@/core/log/types.ts";
import { PROFILE } from "@/core/log/values.ts";
import type { Address, MessageRecord } from "@/core/message.ts";
import type { SessionRecord } from "@/core/session.ts";
import type { EventLog } from "@/worker/event-log.ts";

/** Acker is the authenticated side of an acknowledgement: the address the caller speaks as, and its verified profile. */
export interface Acker {
  address: Address;
  profile?: string;
}

/** MessageLog is what the message store tells the log, inside the transaction of the write it records. */
export interface MessageLog {
  /** atomically runs a store's write and its appends together, so a failed append rolls the write back. */
  atomically<T>(work: () => T): T;
  /** sent records a new message, committing to its body under the salt the store keeps beside it. */
  sent(message: MessageRecord, salt: string): void;
  /** acknowledged records that `by` answered for a message; with no `by`, nobody did and the log says `system`. */
  acknowledged(message: MessageRecord, by?: Acker): void;
}

/** quietMessageLog records nothing, for a store with no log. */
export const quietMessageLog: MessageLog = { atomically: (work) => work(), sent() {}, acknowledged() {} };

/** The side of a message an event acts as: its address, and the profile that answers for it. */
interface Side {
  address: Address;
  profile?: string;
}

/**
 * MessageEvents appends `message_sent` and `message_acknowledged` (#195). The body never enters the log, only its salted
 * hash. A session is named only when `runOf` finds it registered: a local lease named `ws_...` is no run until #191.
 */
export class MessageEvents implements MessageLog {
  constructor(
    private readonly log: EventLog,
    /** The registered run of a session ID, if there is one. */
    private readonly runOf: (id: string) => SessionRecord | undefined,
  ) {}

  atomically<T>(work: () => T): T {
    return this.log.transactionSync(work);
  }

  /** ref is an address as the log names it: a profile, or a registered run. A task or an older key has none. */
  private ref(address: Address): string | undefined {
    if (address.kind === "person") return PROFILE.test(address.id) ? address.id : undefined;
    return address.kind === "session" && this.runOf(address.id) ? address.id : undefined;
  }

  /** actor is a side as an actor: a person is `human`, a session `agent_run` under its profile, nobody `system`. */
  private actor(side?: Side): Actor {
    const profile = side?.profile && PROFILE.test(side.profile) ? side.profile : null;
    if (side?.address.kind === "person")
      return { kind: "human", profile_id: this.ref(side.address) ?? null, agent_profile_id: null };
    return { kind: side ? "agent_run" : "system", profile_id: profile, agent_profile_id: null };
  }

  /** draft appends an event about a message, acting as `side`, or as `system` for none. */
  private draft(kind: EventKind, message: MessageRecord, side?: Side, over: Partial<EventDraft> = {}): void {
    const run =
      side && this.ref(side.address) && side.address.kind === "session" ? this.runOf(side.address.id) : undefined;
    const task = [message.from, message.to].find((address) => address.kind === "task")?.id ?? run?.task;
    const none = { attempt_id: null, delegation_id: null, verdict_id: null, checkpoint_id: null };
    this.log.append({
      kind,
      actor: this.actor(side),
      subject: {
        work_item: task?.toLowerCase() ?? null,
        run_id: run?.id ?? null,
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
    const { from, to, kind, priority, owners } = message;
    const refs = { from: this.ref(from), to: this.ref(to) };
    const present = Object.entries(refs).filter((entry): entry is [string, string] => entry[1] !== undefined);
    const detail = { ...Object.fromEntries(present), message_kind: kind, priority };
    const profile = owners?.from.map(String).find((id) => PROFILE.test(id));
    this.draft(
      "message_sent",
      message,
      { address: from, profile },
      { detail, content_hashes: [bodyHash(salt, message.body)] },
    );
  }

  acknowledged(message: MessageRecord, by?: Acker): void {
    this.draft("message_acknowledged", message, by);
  }
}
