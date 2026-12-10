/** SESSION_COMMITS is how many of a pull request's latest commits wboard reads for session trailers. */
export const SESSION_COMMITS = 30;

// The trailer Claude Code writes on commits it makes, one per line.
const TRAILER = /^Claude-Session:[ \t]*(https:\/\/claude\.ai\/code\/session_[A-Za-z0-9_-]+)[ \t]*$/gm;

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
