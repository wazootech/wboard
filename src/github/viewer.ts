import { absentOf, presentOf, unknownOf } from "@/core/scm/fact.ts";
import type { SourceReader } from "@/core/scm/provider.ts";
import type { Fetch } from "@/core/fetch.ts";
import { createGitHub } from "@/github/client.ts";

interface Viewer {
  login?: unknown;
  databaseId?: unknown;
}

async function viewer(token: string, fetcher?: Fetch): Promise<Viewer> {
  const data = (await createGitHub(token, fetcher).graphql("query { viewer { login databaseId } }", {})) as {
    viewer?: Viewer;
  } | null;
  return data?.viewer ?? {};
}

/** githubViewerLogin is the login of the account `token` belongs to; empty when GitHub names none. */
export async function githubViewerLogin(token: string, fetcher?: Fetch): Promise<string> {
  const { login } = await viewer(token, fetcher);
  return typeof login === "string" ? login : "";
}

/** githubReadActor asks GitHub whose token this is. A failed call throws; a reply without a login is absent. */
export function githubReadActor(token: string, fetcher?: Fetch): SourceReader["readActor"] {
  return async () => {
    const { login, databaseId } = await viewer(token, fetcher);
    if (typeof login !== "string" || !login) return absentOf("GitHub returned no viewer");
    if (typeof databaseId !== "number") return unknownOf("GitHub returned a viewer with no numeric ID");
    return presentOf({ account: String(databaseId), handle: login });
  };
}
