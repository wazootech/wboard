/** SESSION_COMMITS is how many of a pull request's latest commits wboard reads for session trailers. */
export const SESSION_COMMITS = 30;

// A claude.ai Claude Code session link, as Claude Code writes it.
const SESSION_URL = String.raw`https://claude\.ai/code/session_[A-Za-z0-9_-]+`;

// The trailer Claude Code writes on commits it makes, one per line.
const TRAILER = new RegExp(String.raw`^Claude-Session:[ \t]*(${SESSION_URL})[ \t]*$`, "gm");

const WHOLE = new RegExp(`^${SESSION_URL}$`);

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
