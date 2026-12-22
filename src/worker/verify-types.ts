import type { SpendSql } from "@/worker/spend.ts";

/** Keys are what checking a stored record needs: the org's name and the keys its signed records verify under. */
export interface Keys {
  sql: SpendSql;
  org: string;
  delegation: Uint8Array;
  waiver: Uint8Array;
  revocation: Uint8Array;
}

/** Checked is one stored record's result. `refs` says whether it carries a repository reference, if it can. */
export interface Checked {
  ok: boolean;
  refs?: boolean;
}

/** Row is one stored row as read. */
export type Row = Record<string, unknown>;

/** RecordType is one hashed table: how a page of it is read after a row position, and how one row is checked. */
export interface RecordType {
  name: string;
  table: string;
  select: string;
  id: (row: Row) => string;
  check: (row: Row, keys: Keys) => Checked;
}

/** read parses a row's stored JSON. */
export const read = <T>(row: Row, column = "detail") => JSON.parse(String(row[column])) as T;
