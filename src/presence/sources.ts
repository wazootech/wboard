import type { Config } from "@/config/types.ts";
import { parseConfig } from "@/config/parse.ts";
import type { Fetch } from "@/core/fetch.ts";
import { isOurs } from "@/core/scm/transient.ts";
import { boardConfig } from "@/hosted/board-config.ts";
import { bearer, type Verify } from "@/presence/auth.ts";
import { PresenceError } from "@/presence/client.ts";
import { authenticate } from "@/presence/router.ts";

/** SOURCES_PATH is where a server gives org members the board's sources, for a `wboard.yml` that names none. */
export const SOURCES_PATH = "/v1/sources";

/** SourcesDeps is what the sources route needs: the org, the same member check as the presence API, and GitHub. */
export interface SourcesDeps {
  org: string;
  verify: Verify;
  fetch?: Fetch;
}

const error = (status: number, message: string) => Response.json({ error: message }, { status });

/**
 * handleSources answers `GET /v1/sources` with the sources and field names in the org's `.github/wboard.yml`, read as
 * the hosted board reads it, with the asking member's own token. Nothing else in the file is given out.
 */
export async function handleSources(request: Request, deps: SourcesDeps): Promise<Response> {
  const login = await authenticate(request, deps.verify);
  if (login instanceof Response) return login;
  if (request.method !== "GET") return error(405, "method not allowed");
  const github = deps.fetch ?? ((input, init) => fetch(input, init));
  try {
    const { sources, fields } = await boardConfig(deps.org, bearer(request) ?? "", github);
    return Response.json({ sources, fields });
  } catch (caught) {
    if (isOurs(caught)) return error(502, caught.message);
    throw caught;
  }
}

/** withSources returns a config that has sources: as it is when it names some, else with its server's. */
export async function withSources(config: Config, token: string, fetcher: Fetch = fetch): Promise<Config> {
  const { org, server } = config;
  if (config.sources.length > 0 || !server) return config;
  const response = await fetcher(`${server}${SOURCES_PATH}`, {
    headers: { authorization: `bearer ${token}`, "user-agent": "wboard" },
  });
  if (response.status === 404) {
    throw new PresenceError(
      `${server} gives out no sources: check server: in wboard.yml, upgrade that server, or list sources: yourself`,
    );
  }
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  if (!response.ok) {
    throw new PresenceError(`no sources from ${server}: HTTP ${response.status} ${String(body?.error ?? "")}`.trim());
  }
  const { sources, fields } = parseConfig({ org, ...body });
  return { ...config, sources, fields };
}
