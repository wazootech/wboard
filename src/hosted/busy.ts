import { notice } from "@/hosted/notice.ts";
import { type GitHubUnavailable, unavailable } from "@/presence/unavailable.ts";

/** busy is the dashboard's answer to a membership or owner check with no answer. It touches no cookie. */
export function busy(path: string, org: string, error: GitHubUnavailable): Response {
  if (path.startsWith("/api/")) return unavailable(error);
  const again = { href: `/${org}/`, label: "Try again" };
  const refused = error.status === 403;
  const links = refused ? [again, { href: "/auth/logout", label: "Sign out" }] : [again];
  const title = refused ? "GitHub refused the check" : "GitHub did not answer";
  return notice(error.status, title, error.message, links, `/${org}/tokens.css`);
}
