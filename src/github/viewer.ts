import { absentOf, presentOf, unknownOf } from "@/core/scm/fact.ts";
import type { SourceReader } from "@/core/scm/provider.ts";
import type { Fetch } from "@/core/fetch.ts";
import { createGitHub } from "@/github/client.ts";

/** githubReadActor asks GitHub whose token this is. A failed call throws; a reply without a login is absent. */
export function githubReadActor(token: string, fetcher?: Fetch): SourceReader["readActor"] {
  return async () => {
    const data = (await createGitHub(token, fetcher).graphql("query { viewer { login databaseId } }", {})) as {
      viewer?: { login?: unknown; databaseId?: unknown };
    } | null;
    const { login, databaseId } = data?.viewer ?? {};
    if (typeof login !== "string" || !login) return absentOf("GitHub returned no viewer");
    if (typeof databaseId !== "number") return unknownOf("GitHub returned a viewer with no numeric ID");
    return presentOf({ account: String(databaseId), handle: login });
  };
}
