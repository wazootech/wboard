import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { type Canonical, canonicalBytes } from "@/core/log/canonical.ts";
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

/** unwrap turns a value a reader marked Raw back into the string it was stored as. */
function unwrap<T>(value: T | Raw): T | string {
  return value !== null && typeof value === "object" && "unknown" in value ? value.unknown : value;
}

/** HashedFields is every field of an event except `event_hash`, `observed_at`, and `sensitive`. */
function hashedFields(event: LogEvent | ReadEvent): Canonical {
  const { event_hash: _hash, observed_at: _observed, sensitive: _sensitive, ...rest } = event;
  return {
    ...rest,
    kind: unwrap(rest.kind),
    terminal_code: unwrap(rest.terminal_code),
    failure_reason: unwrap(rest.failure_reason),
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

/** newSalt is a fresh 32-byte salt as hex. */
export function newSalt(): string {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
}

/** sensitiveDigest commits to the sensitive fields under the event's salt, so redacting them leaves the chain intact. */
export function sensitiveDigest(saltHex: string, fields: SensitiveFields): string {
  return hmacHex(saltHex, canonicalBytes(fields as unknown as Canonical));
}

/** bodyHash commits to a message body under the message's own salt. */
export function bodyHash(saltHex: string, body: string): ContentHash {
  return { field: "message_body", alg: "hmac-sha256", hex: hmacHex(saltHex, body) };
}

/** bodyMatches checks a body and its salt against a logged content hash. */
export function bodyMatches(saltHex: string, body: string, logged: ContentHash): boolean {
  return logged.alg === "hmac-sha256" && hmacHex(saltHex, body) === logged.hex;
}
