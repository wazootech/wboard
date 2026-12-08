/** SearchSource is a GitHub issue and pull request search, written as on github.com. */
export interface SearchSource {
  search: string;
  /** Most results to read from this source. */
  limit: number;
}

/** ProjectSource is an organization project board. */
export interface ProjectSource {
  project: number;
  /** Keep only items whose Status is one of these. Empty keeps every item. */
  status: string[];
  limit: number;
}

/** Source is one place tasks come from. */
export type Source = SearchSource | ProjectSource;

/** Config is a parsed `wboard.yml`. */
export interface Config {
  /** The GitHub organization projects belong to, and the one presence is shared within. */
  org: string;
  sources: Source[];
  /** The presence server's URL. Without it, the board shows GitHub alone. */
  server?: string;
  /** The project field names wboard reads. */
  fields: { status: string; priority: string };
}

/** DEFAULT_LIMIT is how many tasks a source reads when it does not say. */
export const DEFAULT_LIMIT = 200;
