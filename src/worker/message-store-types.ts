import type { MessageRecord } from "@/core/message.ts";

/** Sent is the result of a send: the message, and whether this send created it or repeated an earlier one. */
export interface Sent {
  created: boolean;
  message: MessageRecord;
}

/** Cursor marks where a page of the board stopped: the last message it showed. */
export interface Cursor {
  createdAt: number;
  id: string;
}

/** Move is the result of moving a message: moved, already there, or refused because the move is not allowed. */
export interface Move {
  kind: "moved" | "same" | "illegal";
  message: MessageRecord;
}
