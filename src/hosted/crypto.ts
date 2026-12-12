/** Encryption for the hosted dashboard's cookies: AES-GCM with a 32-byte key from SESSION_SECRET. */

const toBase64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

function fromBase64(text: string): Uint8Array<ArrayBuffer> | undefined {
  try {
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
}

function secretBytes(secret: string): Uint8Array<ArrayBuffer> | undefined {
  const text = secret.trim();
  if (/^[0-9a-f]{64}$/i.test(text)) return Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));
  return fromBase64(text);
}

/** importKey reads a 32-byte key written as 64 hex digits or base64, or returns undefined when it is not one. */
export async function importKey(secret: string): Promise<CryptoKey | undefined> {
  const bytes = secretBytes(secret);
  if (bytes?.length !== 32) return undefined;
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/**
 * deriveKey derives a separate AES-GCM key for one purpose, such as stored credentials, from the same 32-byte secret,
 * so a cookie key and a credential key are never the same key. It returns undefined when the secret is not 32 bytes.
 */
export async function deriveKey(secret: string, purpose: string): Promise<CryptoKey | undefined> {
  const bytes = secretBytes(secret);
  if (bytes?.length !== 32) return undefined;
  const base = await crypto.subtle.importKey("raw", bytes, "HKDF", false, ["deriveKey"]);
  const params = { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: new TextEncoder().encode(purpose) };
  return crypto.subtle.deriveKey(params, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/** seal encrypts a JSON value into URL-safe text that only `unseal` with the same key can read. */
export async function seal(key: CryptoKey, value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(value));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data));
  const out = new Uint8Array(iv.length + sealed.length);
  out.set(iv);
  out.set(sealed, iv.length);
  return toBase64Url(out);
}

/** unseal decrypts what `seal` made, or returns undefined if it was altered or sealed with another key. */
export async function unseal(key: CryptoKey, text: string): Promise<unknown> {
  const bytes = fromBase64(text);
  if (!bytes || bytes.length < 13) return undefined;
  try {
    const iv = bytes.slice(0, 12);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, bytes.slice(12));
    return JSON.parse(new TextDecoder().decode(plain));
  } catch {
    return undefined;
  }
}
