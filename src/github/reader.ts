import type { Config } from "@/config/types.ts";
import type { TaskReader } from "@/core/task-cache.ts";
import type { Fetch } from "@/core/fetch.ts";
import { createGitHub } from "@/github/client.ts";
import { refreshLists } from "@/github/refresh.ts";
import { readLists } from "@/github/sources.ts";

/** taskReader reads one person's tasks from GitHub with their token. */
export function taskReader(token: string, config: Config, fetcher?: Fetch): TaskReader {
  const github = createGitHub(token, fetcher);
  return {
    full: (onLists) => readLists(github, config, onLists),
    changed: (lists, since) => refreshLists(github, config, lists, since),
  };
}

/** configKey names what a config reads, so a changed `wboard.yml` reads afresh. */
export const configKey = (config: Config): string =>
  JSON.stringify({ org: config.org, sources: config.sources, fields: config.fields });
