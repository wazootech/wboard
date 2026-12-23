import { Said } from "@/core/scm/transient.ts";
/**
 * Signing as a GitHub App (#183), with WebCrypto only, so it runs on Workers. GitHub hands out PKCS#1 keys ("BEGIN RSA
 * PRIVATE KEY"), which WebCrypto cannot import, so this wraps them in PKCS#8 itself. No error here ever carries the key.
 */

/** APP_JWT_SECONDS is how long an App JWT lasts from its `iat`; GitHub allows at most 10 minutes. */
export const APP_JWT_SECONDS = 9 * 60;

/** CLOCK_SKEW_SECONDS backdates `iat`, as GitHub advises, so a clock running ahead of GitHub's does not matter. */
export const CLOCK_SKEW_SECONDS = 60;

const PEM = /-----BEGIN (RSA )?PRIVATE KEY-----([\s\S]*?)-----END \1?PRIVATE KEY-----/;
// AlgorithmIdentifier for rsaEncryption (OID 1.2.840.113549.1.1.1) with NULL parameters.
const RSA_ALGORITHM = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];

/** derLength encodes a DER length: short form under 128, long form above. */
function derLength(length: number): number[] {
  if (length < 0x80) return [length];
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return [0x80 | bytes.length, ...bytes];
}

const der = (tag: number, body: Uint8Array): Uint8Array => new Uint8Array([tag, ...derLength(body.length), ...body]);

/** wrapPkcs1 wraps a PKCS#1 RSAPrivateKey in a PKCS#8 PrivateKeyInfo: version 0, rsaEncryption, then the key. */
export function wrapPkcs1(pkcs1: Uint8Array): Uint8Array {
  const octets = der(0x04, pkcs1);
  const body = new Uint8Array([0x02, 0x01, 0x00, ...RSA_ALGORITHM, ...octets]);
  return der(0x30, body);
}

/**
 * pkcs8FromPem reads a private key from a Worker secret as PKCS#8 DER. It takes PKCS#8 or PKCS#1 PEM, and tolerates
 * literal `\n` escapes, CRLF, and surrounding quotes or spaces, as pasting a key into a dashboard can leave.
 */
export function pkcs8FromPem(secret: string): Uint8Array {
  const text = secret.replaceAll("\\n", "\n").replaceAll("\r", "");
  const match = PEM.exec(text);
  if (!match) throw new Said("GITHUB_APP_PRIVATE_KEY is not a PEM private key");
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob((match[2] ?? "").replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  } catch {
    throw new Said("GITHUB_APP_PRIVATE_KEY is not valid base64 inside its PEM lines");
  }
  return match[1] ? wrapPkcs1(bytes) : bytes;
}

/** importAppKey imports an App's private key for RS256 signing. Its error names the secret, never its value. */
export async function importAppKey(secret: string): Promise<CryptoKey> {
  const pkcs8 = pkcs8FromPem(secret);
  try {
    const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    return await crypto.subtle.importKey("pkcs8", pkcs8, algorithm, false, ["sign"]);
  } catch {
    throw new Said("GITHUB_APP_PRIVATE_KEY is not an RSA private key WebCrypto can import");
  }
}

/** base64url encodes bytes or text without padding, as JWTs do. */
export function base64url(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** AppClaims are an App JWT's claims: the App ID, and when it was issued and expires, in seconds since the epoch. */
export interface AppClaims {
  iss: string;
  iat: number;
  exp: number;
}

/** appClaims are the claims for an App JWT made at `nowMs`: backdated by CLOCK_SKEW_SECONDS, lasting APP_JWT_SECONDS. */
export function appClaims(appId: string, nowMs: number): AppClaims {
  const iat = Math.floor(nowMs / 1000) - CLOCK_SKEW_SECONDS;
  return { iss: appId, iat, exp: iat + APP_JWT_SECONDS };
}

/** signAppJwt signs an RS256 JWT that authenticates as the App to GitHub's `/app` endpoints. */
export async function signAppJwt(appId: string, key: CryptoKey, nowMs: number): Promise<string> {
  const head = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = base64url(JSON.stringify(appClaims(appId, nowMs)));
  const input = new TextEncoder().encode(`${head}.${body}`);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, input);
  return `${head}.${body}.${base64url(new Uint8Array(signature))}`;
}
