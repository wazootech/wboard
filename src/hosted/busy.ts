import { notice } from "@/hosted/notice.ts";
import { TRY_AGAIN, unavailable } from "@/presence/unavailable.ts";

/** busy is the dashboard's answer when GitHub gave none to the membership check. It touches no cookie. */
export function busy(path: string, org: string): Response {
  if (path.startsWith("/api/")) return unavailable();
  const links = [{ href: `/${org}/`, label: "Try again" }];
  return notice(503, "GitHub did not answer", TRY_AGAIN, links, `/${org}/tokens.css`);
}
