import { isFinal } from "@/core/lifecycle.ts";
import type { RunRecord } from "@/core/run.ts";
import { deriveKey, seal, unseal } from "@/hosted/crypto.ts";

/**
 * Session tokens let one cloud session reach wboard as itself (#131): the hosted connector at `/<org>/mcp` and the
 * message API at `/<org>/v1/messages` and `/<org>/v1/runs` (alias `/<org>/v1/sessions`). A token is sealed, not stored, like the connector's
 * own tokens. It is bound to one org, one session, that session's task, and its pilot, and every use checks the
 * session registry, so a session that ended or released its task loses access at once, whatever the expiry says.
 *
 * Usage, where the Worker starts a session (the adapter gets the issuer, never SESSION_SECRET's other keys):
 *
 * ```ts
 * const key = await sessionTokenKey(env.SESSION_SECRET);
 * const issue = sessionTokenIssuer(key, org);
 * const { token, expiresAt } = await issue(record); // put `token` in the session's vault for wboard's host only
 * ```
 */

/** SESSION_TOKEN_PREFIX starts every session token, so it is never mistaken for a GitHub or connector token. */
export const SESSION_TOKEN_PREFIX = "wbs_";

/**
 * SESSION_TOKEN_MS is a session token's longest life: 8 hours, as long as the pilot's GitHub user token the session
 * already holds. Cloud sessions have a spend cap but no time cap; a session that runs longer gets a fresh token the
 * way its GitHub credential is renewed. Ending the session revokes the token sooner.
 */
export const SESSION_TOKEN_MS = 8 * 60 * 60_000;

/** SessionClaim is who a session token acts for. It lives only inside the sealed token. */
export interface SessionClaim {
  /** The org whose board the token reaches. Every other org refuses it. */
  org: string;
  /** wboard's ID for the session, which the token sends as: `session:<id>`. */
  session: string;
  /** The session's task, lower-case `owner/repo#123`: the only task it may claim or update. */
  task: string;
  /** The pilot's GitHub login, the acting login a registered session is checked against. */
  login: string;
  /** The pilot's GitHub account ID. */
  userId: number;
  /** When the token stops working, in ms since the epoch. */
  exp: number;
}

/** SessionToken is an issued token and when it expires, in ms since the epoch. */
export interface SessionToken {
  token: string;
  expiresAt: number;
}

/** IssueSessionToken issues a token for one session record of a fixed org. */
export type IssueSessionToken = (record: RunRecord) => Promise<SessionToken>;

interface Sealed extends SessionClaim {
  kind: "session";
}

/** sessionTokenKey derives the key that seals session tokens from SESSION_SECRET, for that use only. */
export const sessionTokenKey = (secret: string): Promise<CryptoKey | undefined> =>
  deriveKey(secret, "wboard session token");

/** isSessionToken says whether a bearer token is shaped like a session token. It proves nothing about its validity. */
export const isSessionToken = (token: string): boolean => token.startsWith(SESSION_TOKEN_PREFIX);

/**
 * issueSessionToken seals a token for `record` in `org`. It refuses a session that has already ended. The token is a
 * secret: hand it only to the session's vault, and never log it.
 */
export async function issueSessionToken(
  key: CryptoKey,
  org: string,
  record: RunRecord,
  now: number = Date.now(),
): Promise<SessionToken> {
  if (isFinal(record.state)) throw new Error(`session ${record.id} has ended`);
  const exp = now + SESSION_TOKEN_MS;
  const { id: session, task, pilot: login, userId } = record;
  const sealed: Sealed = { kind: "session", org: org.toLowerCase(), session, task, login, userId, exp };
  return { token: SESSION_TOKEN_PREFIX + (await seal(key, sealed)), expiresAt: exp };
}

/** sessionTokenIssuer binds issueSessionToken to one key and org: the `(record) => { token, expiresAt }` the adapter calls. */
export const sessionTokenIssuer =
  (key: CryptoKey, org: string, now: () => number = Date.now): IssueSessionToken =>
  (record) =>
    issueSessionToken(key, org, record, now());

const isClaim = (value: Partial<Sealed> | undefined): value is Sealed =>
  value?.kind === "session" &&
  typeof value.org === "string" &&
  typeof value.session === "string" &&
  typeof value.task === "string" &&
  typeof value.login === "string" &&
  typeof value.userId === "number" &&
  typeof value.exp === "number";

/**
 * openSessionToken unseals a session token, or returns undefined when it is another kind of token, altered, sealed
 * with another key, or expired. It does not check the registry: the org's PresenceObject does that on each use.
 */
export async function openSessionToken(key: CryptoKey, token: string, now: number): Promise<SessionClaim | undefined> {
  if (!isSessionToken(token)) return undefined;
  const sealed = (await unseal(key, token.slice(SESSION_TOKEN_PREFIX.length))) as Partial<Sealed> | undefined;
  if (!isClaim(sealed) || sealed.exp <= now) return undefined;
  const { org, session, task, login, userId, exp } = sealed;
  return { org, session, task, login, userId, exp };
}
