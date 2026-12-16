import { parse as parseYaml } from "yaml";
import { ConfigError, parseConfig } from "@/config/parse.ts";
import type { Config } from "@/config/types.ts";
import type { Fetch } from "@/github/client.ts";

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

/**
 * fetchBoardConfig reads the hosted board's sources from `<org>/.github/wboard.yml` with the signed-in person's token,
 * or anonymously without one. `org` defaults to the board's org. A missing or broken file is a ConfigError that says
 * how to fix it.
 */
export async function fetchBoardConfig(org: string, token: string | undefined, fetcher: Fetch): Promise<Config> {
  const where = `${org}/.github/wboard.yml`;
  const headers: Record<string, string> = { accept: "application/vnd.github.raw+json", "user-agent": "wboard" };
  if (token) headers.authorization = `bearer ${token}`;
  const response = await fetcher(
    `https://api.github.com/repos/${encodeURIComponent(org)}/.github/contents/wboard.yml`,
    {
      headers,
    },
  );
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
  try {
    document = parseYaml(await response.text());
  } catch (error) {
    throw new ConfigError(`${where} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    return parseConfig(isRecord(document) ? { org, ...document } : document);
  } catch (error) {
    if (error instanceof ConfigError) throw new ConfigError(`in ${where}: ${error.message}`);
    throw error;
  }
}
