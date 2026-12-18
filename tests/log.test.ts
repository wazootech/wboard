import { describe, expect, test } from "bun:test";
import { canonicalize } from "@/core/log/canonical.ts";
import { EVENT_KINDS, FAILURE_REASONS } from "@/core/log/enums.ts";
import {
  bodyHash,
  bodyMatches,
  eventHash,
  genesisHash,
  hmacHex,
  newSalt,
  sensitiveDigest,
  sha256Hex,
} from "@/core/log/hash.ts";
import { type LogEvent, type Raw, type ReadEvent } from "@/core/log/types.ts";
import { verifyRange } from "@/core/log/verify.ts";

const NOBODY = { kind: "system", profile_id: null, agent_profile_id: null } as const;
const NO_REFS = {
  work_item: null,
  run_id: null,
  attempt_id: null,
  delegation_id: null,
  message_id: null,
  verdict_id: null,
  checkpoint_id: null,
  target_run_id: null,
  supersedes_seq: null,
} as const;

/** chain builds n linked events for an org, each with a different detail. */
function chain(n: number, org = "wazootech"): LogEvent[] {
  const events: LogEvent[] = [];
  let prev = genesisHash(org);
  for (let seq = 1; seq <= n; seq++) {
    const event: LogEvent = {
      schema_version: 1,
      org,
      seq,
      id: `evt_${seq}`,
      run_seq: null,
      recorded_at: 1000 + seq,
      kind: "run_claimed",
      actor: NOBODY,
      subject: { ...NO_REFS, run_id: "ws_1" },
      terminal_code: null,
      failure_reason: null,
      activity: null,
      definition_hash: null,
      observed_at: 500 + seq,
      detail: { cents: seq },
      content_hashes: [],
      sensitive: null,
      sensitive_digest: null,
      prev_hash: prev,
      event_hash: "",
    };
    event.event_hash = eventHash(event);
    events.push(event);
    prev = event.event_hash;
  }
  return events;
}

describe("canonical form", () => {
  test("sorts keys, drops whitespace, and ignores insertion order", () => {
    expect(canonicalize({ b: [1, { d: null, c: true }], a: "x" })).toBe('{"a":"x","b":[1,{"c":true,"d":null}]}');
    expect(canonicalize({ a: 1, b: 2 })).toBe(canonicalize({ b: 2, a: 1 }));
  });

  test("sorts keys by UTF-16 code unit", () => {
    expect(canonicalize({ "\u{1F600}": 1, "\uFB33": 2, z: 3 })).toBe('{"z":3,"\u{1F600}":1,"\uFB33":2}');
  });

  test("refuses a float", () => {
    expect(() => canonicalize({ a: 1.5 })).toThrow();
    expect(() => canonicalize({ a: Number.NaN })).toThrow();
  });

  test("refuses a lone surrogate, an array hole, and a non-plain object", () => {
    expect(() => canonicalize("\uD800")).toThrow();
    const holey = [1];
    holey.length = 2;
    expect(() => canonicalize(holey)).toThrow();
    expect(() => canonicalize(new Date(0) as never)).toThrow();
  });
});

describe("hashing", () => {
  test("SHA-256 and the genesis hash match known vectors", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(genesisHash("wazootech")).toBe("97754cb7b290b44be04d1d42534c35b4c365c3d4f6fa9aa75309f435ecfe4bfd");
  });

  test("HMAC-SHA-256 matches RFC 4231 test case 2", () => {
    expect(hmacHex("4a656665", "what do ya want for nothing?")).toBe(
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
    );
  });

  test("a golden envelope keeps its hash", () => {
    expect(chain(1)[0]!.event_hash).toBe("d41f11ccb5f8588386b7ca13e6835c5326f8b8221a2d6e8bdb4b772e8475563a");
  });

  test("observed_at and sensitive stay out of the hash", () => {
    const event = chain(1)[0]!;
    expect(eventHash({ ...event, observed_at: 1, sensitive: { why: "x" } })).toBe(event.event_hash);
  });

  const CHANGES: Array<[string, unknown]> = [
    ["schema_version", 2],
    ["org", "other"],
    ["seq", 9],
    ["id", "evt_9"],
    ["run_seq", 1],
    ["recorded_at", 1],
    ["kind", "run_started"],
    ["actor", { ...NOBODY, kind: "human" }],
    ["subject", { ...NO_REFS, run_id: "ws_2" }],
    ["terminal_code", "failed"],
    ["failure_reason", "no_budget"],
    ["activity", "coding"],
    ["definition_hash", "ab"],
    ["detail", { cents: 99 }],
    ["content_hashes", [{ field: "message_body", alg: "hmac-sha256", hex: "ab" }]],
    ["sensitive_digest", "ab"],
    ["prev_hash", "ab"],
  ];
  test.each(CHANGES)("changing %s changes the hash", (key, value) => {
    const event = chain(1)[0]!;
    expect(eventHash({ ...event, [key]: value } as LogEvent)).not.toBe(event.event_hash);
  });

  test("a body hash needs its salt, and differs per salt", () => {
    const salt = newSalt();
    expect(() => bodyHash(salt, "\uD800")).toThrow();
    expect(() => bodyMatches(salt, "\uD800", bodyHash(salt, "\uFFFD"))).toThrow();
    const logged = bodyHash(salt, "ship it");
    expect(bodyMatches(salt, "ship it", logged)).toBe(true);
    expect(bodyMatches(salt, "ship it!", logged)).toBe(false);
    expect(bodyMatches(newSalt(), "ship it", logged)).toBe(false);
    expect(logged.hex).not.toBe(sha256Hex("ship it"));
    expect(bodyMatches(salt, "ship it", { ...logged, field: "other" } as never)).toBe(false);
  });

  test("a salt must be 32 bytes as hex", () => {
    for (const salt of ["", "00", "zz".repeat(32)]) {
      expect(() => bodyHash(salt, "ship it")).toThrow();
      expect(() => sensitiveDigest(salt, { why: "a" })).toThrow();
    }
  });

  test("the sensitive digest ignores a key set to undefined", () => {
    const salt = newSalt();
    expect(sensitiveDigest(salt, { why: undefined, decision: "x" })).toBe(sensitiveDigest(salt, { decision: "x" }));
  });

  test("the sensitive digest depends on the salt and the fields", () => {
    const salt = newSalt();
    expect(sensitiveDigest(salt, { why: "a" })).toBe(sensitiveDigest(salt, { why: "a" }));
    expect(sensitiveDigest(salt, { why: "a" })).not.toBe(sensitiveDigest(salt, { why: "b" }));
    expect(sensitiveDigest(salt, { why: "a" })).not.toBe(sensitiveDigest(newSalt(), { why: "a" }));
  });
});

describe("verifyRange", () => {
  const anchor = genesisHash("wazootech");

  test("accepts an intact chain, and a range anchored mid-chain", () => {
    const events = chain(5);
    expect(verifyRange(events, anchor)).toEqual({ ok: true, count: 5 });
    expect(verifyRange(events.slice(2), events[1]!.event_hash)).toEqual({ ok: true, count: 3 });
    expect(verifyRange([], anchor)).toEqual({ ok: true, count: 0 });
  });

  test("reports the first broken seq for a removed event", () => {
    const events = chain(5);
    expect(verifyRange([events[0]!, events[1]!, events[3]!, events[4]!], anchor)).toEqual({
      ok: false,
      brokenSeq: 3,
      why: "sequence",
    });
  });

  test("reports the first broken seq for a removed first event", () => {
    expect(verifyRange(chain(3).slice(1), anchor)).toMatchObject({ ok: false, brokenSeq: 2, why: "prev_hash" });
  });

  test("reports a reordered event", () => {
    const events = chain(4);
    expect(verifyRange([events[0]!, events[2]!, events[1]!, events[3]!], anchor)).toEqual({
      ok: false,
      brokenSeq: 2,
      why: "sequence",
    });
  });

  test("reports an edited field at its own seq", () => {
    const events = chain(4);
    events[2] = { ...events[2]!, detail: { cents: 999 } };
    expect(verifyRange(events, anchor)).toEqual({ ok: false, brokenSeq: 3, why: "event_hash" });
  });

  test("reports a float, a huge number, and a bad event as breaks, not throws", () => {
    for (const cents of [2.5, 2 ** 60, Number.NaN]) {
      const events = chain(3);
      events[1] = { ...events[1]!, detail: { cents } };
      expect(verifyRange(events, anchor)).toEqual({ ok: false, brokenSeq: 2, why: "malformed" });
    }
    const events = chain(3);
    events[1] = null as never;
    expect(verifyRange(events, anchor)).toMatchObject({ ok: false, brokenSeq: 2, why: "malformed" });
  });

  test("reports a numeric brokenSeq when the first event's seq is malformed", () => {
    for (const seq of ["1", 1.5, Number.NaN, {}, [1], true, "\u001b[31mred"]) {
      const events = chain(2);
      events[0] = { ...events[0]!, seq } as never;
      const result = verifyRange(events, anchor);
      expect(result).toMatchObject({ ok: false, why: "malformed" });
      expect(typeof (result as { brokenSeq: unknown }).brokenSeq).toBe("number");
    }
  });

  test("reports a self-consistent forged event inserted after event 2", () => {
    const events = chain(3);
    const forged: LogEvent = {
      ...events[1]!,
      seq: 3,
      id: "evt_3",
      prev_hash: events[1]!.event_hash,
      detail: { cents: 7 },
    };
    forged.event_hash = eventHash(forged);
    expect(verifyRange([events[0]!, events[1]!, forged, events[2]!], anchor)).toEqual({
      ok: false,
      brokenSeq: 4,
      why: "sequence",
    });
  });

  test("still passes after the sensitive fields are redacted", () => {
    const salt = newSalt();
    const event = chain(1)[0]!;
    event.sensitive_digest = sensitiveDigest(salt, { why: "private" });
    event.event_hash = eventHash(event);
    const redacted = { ...event, sensitive: null };
    expect(verifyRange([redacted], anchor)).toEqual({ ok: true, count: 1 });
  });

  test("keeps unknown values exactly, and they still verify", () => {
    const [first] = chain(1);
    const future = {
      ...first!,
      kind: "run_teleported",
      terminal_code: "vanished",
      failure_reason: "gremlins",
      activity: "levitating",
    };
    const hash = eventHash(future as unknown as LogEvent);
    const stored = { ...future, event_hash: hash };
    const read: ReadEvent = {
      ...stored,
      kind: { unknown: "run_teleported" },
      terminal_code: { unknown: "vanished" },
      failure_reason: { unknown: "gremlins" },
      activity: { unknown: "levitating" },
    };
    expect(eventHash(read)).toBe(hash);
    expect(verifyRange([read], anchor)).toEqual({ ok: true, count: 1 });
  });
});

describe("Raw values", () => {
  const anchor = genesisHash("wazootech");
  const stored = chain(1)[0]!;
  const BAD: Array<[string, Partial<ReadEvent>]> = [
    ["a known kind", { kind: { unknown: "run_claimed" } }],
    ["a known kind with an extra key", { kind: { unknown: "run_claimed", extra: "smuggled" } as Raw }],
    ["a null terminal_code", { terminal_code: { unknown: null } as never }],
    ["a known activity", { activity: { unknown: "coding" } }],
    ["a non-string value", { failure_reason: { unknown: 5 } as never }],
  ];
  test.each(BAD)("an edit to %s is a break", (_name, change) => {
    expect(verifyRange([{ ...stored, ...change } as ReadEvent], anchor)).toEqual({
      ok: false,
      brokenSeq: 1,
      why: "malformed",
    });
  });
});

describe("taxonomy", () => {
  test("has the lists #195 names, without repeats", () => {
    expect(EVENT_KINDS).toHaveLength(49);
    expect(FAILURE_REASONS).toHaveLength(18);
    expect(new Set(EVENT_KINDS).size).toBe(49);
    expect(new Set(FAILURE_REASONS).size).toBe(18);
  });
});
