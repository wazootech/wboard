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
  /** Priority values to read first, so they show while the rest load. Absent reads in project order. */
  first?: string[];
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
  /** This machine's runner settings, when it can start sessions. */
  runner?: RunnerConfig;
  /** Which Claude models cloud sessions may use. Absent allows every model the paying key can use. */
  models?: ModelsConfig;
  /** Limits on cloud sessions; always set, with defaults for what the file leaves out. */
  cloud: CloudConfig;
}

/** CloudConfig is the `cloud:` section of `wboard.yml`. */
export interface CloudConfig {
  /** Dollar caps on what the org's key spends. A person's own key gets only the session cap. */
  caps: {
    /** Dollars per session, which is also the session's budget. */
    session: number;
    /** Dollars per person per calendar month (UTC). */
    person: number;
    /** Dollars for the whole org per calendar month; absent means no org cap. */
    org?: number;
  };
}

/** ModelsConfig narrows the model picker. */
export interface ModelsConfig {
  /** Model IDs people may pick, such as `claude-sonnet-5-5`. Empty allows every model the key can use. */
  allow: string[];
  /** The model picked unless the person chooses another. */
  default?: string;
}

/** RunnerConfig says where checkouts live and how to launch each harness. */
export interface RunnerConfig {
  /** A folder holding `repos/<repo>` checkouts; worktrees go in `worktrees/<repo>/`. */
  root: string;
  /**
   * The program and arguments to run per harness, as an array (never a shell line). `{prompt}`, `{cwd}`, and `{task}`
   * in an argument are replaced.
   */
  harnesses: Record<string, string[]>;
}

/** DEFAULT_LIMIT is how many tasks a source reads when it does not say. */
export const DEFAULT_LIMIT = 200;
