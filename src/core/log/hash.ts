import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { type Canonical, canonicalBytes } from "@/core/log/canonical.ts";
import { ACTIVITIES, EVENT_KINDS, FAILURE_REASONS, TERMINAL_CODES } from "@/core/log/enums.ts";
import type { ContentHash, LogEvent, Raw, ReadEvent, SensitiveFields } from "@/core/log/types.ts";

const TEXT = new TextEncoder();

/** sha256Hex is SHA-256 over bytes or UTF-8 text, as lower-case hex. Synchronous, so an append stays in one transaction. */
export function sha256Hex(data: string | Uint8Array): string {
  return bytesToHex(sha256(typeof data === "string" ? TEXT.encode(data) : data));
}

/** genesisHash is the `prev_hash` of an org's first event. */
export function genesisHash(org: string): string {
  return sha256Hex(`wboard-log-v1 genesis ${org}`);
}

/**
 * unwrap turns a Raw back into the string it was stored as. A Raw must be exactly `{ unknown: <string> }` with a string
 * the reader does not know, so a known value cannot be hidden in one. Anything else throws.
 */
function unwrap(value: string | Raw | null, known: readonly string[]): string | null {
  if (value === null || typeof value === "string") return value;
  const keys = value && typeof value === "object" ? Object.keys(value) : [];
  if (keys.length === 1 && keys[0] === "unknown" && typeof value.unknown === "string" && !known.includes(value.unknown))
    return value.unknown;
  throw new Error("malformed Raw value");
}

/** hashedFields is every field of an event except `event_hash`, `observed_at`, and `sensitive`. */
function hashedFields(event: LogEvent | ReadEvent): Canonical {
  const { event_hash: _hash, observed_at: _observed, sensitive: _sensitive, ...rest } = event;
  return {
    ...rest,
    kind: unwrap(rest.kind, EVENT_KINDS),
    terminal_code: unwrap(rest.terminal_code, TERMINAL_CODES),
    failure_reason: unwrap(rest.failure_reason, FAILURE_REASONS),
    activity: unwrap(rest.activity, ACTIVITIES),
  } as unknown as Canonical;
}

/** eventHash is SHA-256 over the canonical form of the event's chained fields, as hex. */
export function eventHash(event: LogEvent | ReadEvent): string {
  return bytesToHex(sha256(canonicalBytes(hashedFields(event))));
}

/** hmacHex is HMAC-SHA-256 with a hex salt as the key, as hex. */
export function hmacHex(saltHex: string, data: string | Uint8Array): string {
  return bytesToHex(hmac(sha256, hexToBytes(saltHex), typeof data === "string" ? TEXT.encode(data) : data));
}

/** requireSalt throws unless a salt is 32 bytes as 64 hex characters, so a short or empty salt cannot pass quietly. */
function requireSalt(saltHex: string): void {
  if (!/^[0-9a-f]{64}$/i.test(saltHex)) throw new Error("a salt is 32 bytes as 64 hex characters");
}

/** requireWellFormed throws on a lone surrogate, which UTF-8 encoding would silently turn into U+FFFD. */
function requireWellFormed(body: string): void {
  if (!body.isWellFormed()) throw new Error("a message body must be well-formed Unicode");
}

/** newSalt is a fresh 32-byte salt as hex. */
export function newSalt(): string {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
}

/** sensitiveDigest commits to the sensitive fields under the event's salt, so redacting them leaves the chain intact. */
export function sensitiveDigest(saltHex: string, fields: SensitiveFields): string {
  requireSalt(saltHex);
  const defined = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
  return hmacHex(saltHex, canonicalBytes(defined as Canonical));
}

/** bodyHash commits to a message body under the message's own salt. */
export function bodyHash(saltHex: string, body: string): ContentHash {
  requireSalt(saltHex);
  requireWellFormed(body);
  return { field: "message_body", alg: "hmac-sha256", hex: hmacHex(saltHex, body) };
}

/** bodyMatches checks a body and its salt against a logged content hash. */
export function bodyMatches(saltHex: string, body: string, logged: ContentHash): boolean {
  requireSalt(saltHex);
  requireWellFormed(body);
  return logged.field === "message_body" && logged.alg === "hmac-sha256" && hmacHex(saltHex, body) === logged.hex;
}
