import type { Fetch } from "@/github/client.ts";

/** viewerTeams lists the teams the token's user belongs to as lower case "org/slug"; [] when GitHub will not say. */
export async function viewerTeams(token: string, fetcher: Fetch = fetch): Promise<string[]> {
  try {
    const response = await fetcher("https://api.github.com/user/teams?per_page=100", {
      signal: AbortSignal.timeout(2000),
      headers: { authorization: `bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "wboard" },
    });
    if (!response.ok) return [];
    const body: unknown = await response.json();
    if (!Array.isArray(body)) return [];
    return body.flatMap((team: { slug?: unknown; organization?: { login?: unknown } }) =>
      typeof team?.slug === "string" && typeof team.organization?.login === "string"
        ? `${team.organization.login}/${team.slug}`.toLowerCase()
        : [],
    );
  } catch {
    return [];
  }
}
