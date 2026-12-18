import { expect, test } from "bun:test";
import { genesisHash } from "@/core/log/hash.ts";
import { verifyRange } from "@/core/log/verify.ts";
import { EventLog } from "@/worker/event-log.ts";
import { REDACTED, redact } from "@/worker/redact.ts";
import { draft, NOW } from "./fixtures/event-draft.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const ORG = "acme";
const BY = `prof_${"a".repeat(8)}-aaaa-aaaa-aaaa-${"a".repeat(12)}`;

function setup() {
  const sql = memorySql();
  const log = new EventLog(
    sql,
    () => ORG,
    () => NOW,
  );
  log.append(draft({ sensitive: { why: "needs a person", labels: { team: "core" } } }));
  log.append(draft({ sensitive: { why: "kept" } }, "ws_2"));
  return { sql, log };
}

test("redaction deletes the sensitive row, names the fields, and leaves the chain verifying", () => {
  const { sql, log } = setup();
  const before = sql.exec("SELECT envelope FROM events WHERE seq = 1").toArray()[0]?.envelope;
  const tomb = redact(log, 1, BY, "privacy", NOW);
  expect(tomb).toMatchObject({ kind: "redaction_tombstone_recorded", subject: { supersedes_seq: 1 } });
  expect(tomb?.detail).toEqual({ fields: "why,labels", category: "privacy" });
  expect(sql.exec("SELECT envelope FROM events WHERE seq = 1").toArray()[0]?.envelope).toBe(before);
  expect(
    sql
      .exec("SELECT seq FROM event_sensitive")
      .toArray()
      .map((row) => row.seq),
  ).toEqual([2]);
  const events = log.range(0, 10);
  expect(verifyRange(events, genesisHash(ORG))).toMatchObject({ ok: true });
  expect(events[0]?.sensitive).toEqual({ why: REDACTED, labels: { redacted: REDACTED } });
  expect(events[1]?.sensitive).toEqual({ why: "kept" });
  expect(JSON.stringify(events)).not.toContain("needs a person");
});

test("redacting twice, or an event with no sensitive fields, records nothing", () => {
  const { log } = setup();
  log.append(draft());
  expect(redact(log, 4, BY, "secret", NOW)).toBeUndefined();
  expect(redact(log, 99, BY, "secret", NOW)).toBeUndefined();
  expect(redact(log, 1, BY, "secret", NOW)).toBeDefined();
  expect(redact(log, 1, BY, "secret", NOW)).toBeUndefined();
  expect(log.range(0, 20).filter((event) => event.kind === "redaction_tombstone_recorded")).toHaveLength(1);
});

test("a failed tombstone append leaves the sensitive fields in place", () => {
  const { sql, log } = setup();
  expect(() => redact(log, 1, "not-a-profile", "privacy", NOW)).toThrow();
  expect(sql.exec("SELECT seq FROM event_sensitive").toArray()).toHaveLength(2);
  expect(() => redact(log, 1, BY, "because I said so" as "privacy", NOW)).toThrow();
});
