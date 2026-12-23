import { fromGitHub } from "@/core/scm/note.ts";
import { parse as parseYaml } from "yaml";
import { ConfigError, parseConfig } from "@/config/parse.ts";
import type { Config } from "@/config/types.ts";
import { sourceOf } from "@/core/definition/build.ts";
import type { Fetch } from "@/core/fetch.ts";
import { keyedCache } from "@/web/cache.ts";

/** ConfigRead is a parsed `wboard.yml` and the identity of the raw bytes it came from. */
export interface ConfigRead {
  config: Config;
  /** sourceHash is `.github/wboard.yml:<sha256 of the raw bytes>`; the text itself is never kept. */
  sourceHash: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * ConfigReadError is GitHub answering a read of wboard.yml with something but the file. It carries the HTTP status and
 * whether the answer looked like a rate limit, so callers need not parse the message.
 */
export class ConfigReadError extends ConfigError {
  constructor(
    message: string,
    readonly status: number,
    /** rateLimited is true when the answer says the limit is used up: no requests left, or a retry-after. */
    readonly rateLimited: boolean,
  ) {
    super(message);
  }
}

const configs = keyedCache<ConfigRead>(60_000);

/** boardConfig reads the org's `wboard.yml` with a person's token, shared across people for a minute. */
export const boardConfig = async (org: string, token: string, fetcher: Fetch): Promise<Config> =>
  (await boardConfigRead(org, token, fetcher)).config;

/** boardConfigRead is boardConfig with the hash of the file's raw bytes beside it. */
export const boardConfigRead = (org: string, token: string, fetcher: Fetch): Promise<ConfigRead> =>
  configs(org, () => fetchBoardConfigWithSource(org, token, fetcher));

/**
 * fetchBoardConfig reads the hosted board's sources from `<org>/.github/wboard.yml` with the signed-in person's token,
 * or anonymously without one. `org` defaults to the board's org. A missing or broken file is a ConfigError that says
 * how to fix it.
 */
export async function fetchBoardConfig(org: string, token: string | undefined, fetcher: Fetch): Promise<Config> {
  return (await fetchBoardConfigWithSource(org, token, fetcher)).config;
}

/** fetchBoardConfigWithSource is fetchBoardConfig that also returns the hash of the file's raw bytes. */
export async function fetchBoardConfigWithSource(
  org: string,
  token: string | undefined,
  fetcher: Fetch,
): Promise<ConfigRead> {
  const where = `${org}/.github/wboard.yml`;
  const headers: Record<string, string> = { accept: "application/vnd.github.raw+json", "user-agent": "wboard" };
  if (token) headers.authorization = `bearer ${token}`;
  const response = await fetcher(
    `https://api.github.com/repos/${encodeURIComponent(org)}/.github/contents/wboard.yml`,
    {
      headers,
    },
  ).catch((error: unknown) => {
    throw fromGitHub(error);
  });
  if (response.status === 404) {
    throw new ConfigError(`${where} does not exist yet. Add it with the board's sources (see wboard.example.yml).`);
  }
  if (!response.ok) {
    const limited = response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after");
    throw new ConfigReadError(
      `could not read ${where}: GitHub returned HTTP ${response.status}`,
      response.status,
      limited,
    );
  }
  let document: unknown;
  const bytes = new Uint8Array(await response.arrayBuffer());
  try {
    document = parseYaml(new TextDecoder().decode(bytes));
  } catch (error) {
    throw new ConfigError(`${where} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    const config = parseConfig(isRecord(document) ? { org, ...document } : document);
    return { config, sourceHash: sourceOf(".github/wboard.yml", bytes) };
  } catch (error) {
    if (error instanceof ConfigError) throw new ConfigError(`in ${where}: ${error.message}`);
    throw error;
  }
}
