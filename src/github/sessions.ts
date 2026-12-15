/** SESSION_COMMITS is how many of a pull request's latest commits wboard reads for session trailers. */
export const SESSION_COMMITS = 30;

// A claude.ai Claude Code session link, as Claude Code writes it.
const SESSION_URL = String.raw`https://claude\.ai/code/session_[A-Za-z0-9_-]+`;

// The trailer Claude Code writes on commits it makes, one per line.
const TRAILER = new RegExp(String.raw`^Claude-Session:[ \t]*(${SESSION_URL})[ \t]*$`, "gm");

const WHOLE = new RegExp(`^${SESSION_URL}$`);

// A Claude Console link to a Managed Agents session, as the cloud runner records it (#78).
const CONSOLE_URL =
  /^https:\/\/platform\.claude\.com\/workspaces\/[A-Za-z0-9_-]+\/agents\/sessions\/sesn_[A-Za-z0-9]+$/;

/** isWatchUrl says whether `value` is a link a person can watch a session at: a claude.ai or Console session link. */
export function isWatchUrl(value: unknown): value is string {
  return isSessionUrl(value) || (typeof value === "string" && value.length <= 200 && CONSOLE_URL.test(value));
}

/** isSessionUrl says whether `value` is exactly one claude.ai session link, the same shape as a commit trailer's. */
export function isSessionUrl(value: unknown): value is string {
  return typeof value === "string" && value.length <= 200 && WHOLE.test(value);
}

/** sessionUrls returns the session links in commit messages' `Claude-Session` trailers, deduped, in first-seen order. */
export function sessionUrls(messages: string[]): string[] {
  const seen = new Set<string>();
  for (const message of messages) {
    for (const match of message.matchAll(TRAILER)) {
      if (match[1]) seen.add(match[1]);
    }
  }
  return [...seen];
}
