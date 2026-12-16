import type { GitHubAccess } from "@/backend/contract.ts";
import { GITHUB_TIMEOUT_MS, GitHubError } from "@/backend/review-policy/pull.ts";
import { importAppKey, signAppJwt } from "@/github/app-jwt.ts";
import type { Fetch } from "@/github/client.ts";

/**
 * GitHub App installation tokens (#183): wboard signs as its App, finds the org's installation, and mints a token for
 * one repository with only the permissions asked for. Tokens are cached per isolate until REFRESH_EARLY_MS before they
 * expire. No error or log line here carries the key, the JWT, or a token.
 */

/** REFRESH_EARLY_MS is how long before a cached token expires that wboard mints a new one instead. */
export const REFRESH_EARLY_MS = 5 * 60_000;

/** Permissions are the installation permissions a token asks for, such as `{ contents: "read" }`. */
export type Permissions = Readonly<Record<string, "read" | "write">>;

/** TokenRequest is one token: for a repository of an org, with these permissions. */
export interface TokenRequest {
  org: string;
  repo: string;
  permissions: Permissions;
  /** fresh skips the cache, for a token handed to a session, which needs its full hour. */
  fresh?: boolean;
}

/** AppConfig is the App's ID, its private key as PEM, and how to reach GitHub. */
export interface AppConfig {
  appId: string;
  privateKey: string;
  fetch: Fetch;
  now?: () => number;
}

/** AppCache holds an isolate's App state: the imported key, each org's installation, and minted tokens. */
export interface AppCache {
  keys: Map<string, Promise<CryptoKey>>;
  installations: Map<string, Promise<number>>;
  tokens: Map<string, Promise<GitHubAccess>>;
}

/** newAppCache is an empty AppCache. */
export const newAppCache = (): AppCache => ({ keys: new Map(), installations: new Map(), tokens: new Map() });

const SHARED = newAppCache();

/** AppTokenError is a failed App call, with GitHub's status, so isTransient can tell a rate limit from a refusal. */
export class AppTokenError extends GitHubError {
  constructor(status: number, what: string) {
    super(status, what);
    this.message = `the GitHub App could not ${what}: GitHub returned HTTP ${status}`;
  }
}

/** permissionKey is a stable spelling of a permission set, for the cache key. */
const permissionKey = (permissions: Permissions) =>
  Object.entries(permissions)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, level]) => `${name}:${level}`)
    .join(",");

/** once caches a promise under a key, and forgets it if it fails, so the next call tries again. */
function once<T>(map: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> {
  const cached = map.get(key);
  if (cached) return cached;
  const made = make();
  map.set(key, made);
  made.catch(() => map.delete(key));
  return made;
}

/** GitHubApp mints installation tokens for one App. */
export class GitHubApp {
  private readonly now: () => number;

  constructor(
    private readonly config: AppConfig,
    private readonly cache: AppCache = SHARED,
  ) {
    this.now = config.now ?? Date.now;
  }

  private async call(path: string, init: RequestInit, what: string): Promise<unknown> {
    const key = await once(this.cache.keys, this.config.privateKey, () => importAppKey(this.config.privateKey));
    const jwt = await signAppJwt(this.config.appId, key, this.now());
    const headers = { accept: "application/vnd.github+json", authorization: `bearer ${jwt}`, "user-agent": "wboard" };
    const signal = AbortSignal.timeout(GITHUB_TIMEOUT_MS);
    const response = await this.config
      .fetch(`https://api.github.com${path}`, { ...init, headers, signal })
      .catch((error: unknown) => {
        // Keep the kind, so isTransient still sees a network failure or a timeout, but never the runtime's text.
        const name = typeof error === "object" && error !== null ? (error as { name?: unknown }).name : undefined;
        if (name === "TimeoutError" || name === "AbortError")
          throw new DOMException(`could not ${what}: timed out`, name);
        throw new TypeError(`could not ${what}: GitHub could not be reached`);
      });
    if (!response.ok) throw new AppTokenError(response.status, what);
    // A parse error can quote the body, which may hold a token, so it is replaced with wboard's own message.
    return response.json().catch(() => {
      throw new Error(`GitHub gave an unreadable answer when asked to ${what}`);
    });
  }

  private installation(org: string): Promise<number> {
    return once(this.cache.installations, `${this.config.appId}|${org}`, async () => {
      const path = `/orgs/${encodeURIComponent(org)}/installation`;
      const json = (await this.call(path, { method: "GET" }, `find its installation on ${org}`)) as { id?: unknown };
      if (typeof json.id !== "number") throw new Error(`GitHub gave no installation ID for the App on ${org}`);
      return json.id;
    });
  }

  private async mint(request: TokenRequest): Promise<GitHubAccess> {
    const { org, repo, permissions } = request;
    const id = await this.installation(org);
    const body = JSON.stringify({ repositories: [repo], permissions });
    const what = `mint a token for ${org}/${repo}`;
    const json = (await this.call(`/app/installations/${id}/access_tokens`, { method: "POST", body }, what).catch(
      (error: unknown) => {
        // The App may have been reinstalled under a new ID; look it up again next time.
        this.cache.installations.delete(`${this.config.appId}|${org}`);
        throw error;
      },
    )) as { token?: unknown; expires_at?: unknown };
    const expiresAt = typeof json.expires_at === "string" ? Date.parse(json.expires_at) : Number.NaN;
    if (typeof json.token !== "string" || Number.isNaN(expiresAt)) throw new Error(`GitHub gave no token for ${what}`);
    return { token: json.token, expiresAt };
  }

  /** token returns a token for one repository, from the cache unless it is fresh or near its expiry. */
  async token(request: TokenRequest): Promise<GitHubAccess> {
    const org = request.org.toLowerCase();
    if (!org || !request.repo) throw new Error("an App token needs an org and a repository");
    const key = `${this.config.appId}|${org}|${request.repo.toLowerCase()}|${permissionKey(request.permissions)}`;
    const pending = this.cache.tokens.get(key);
    if (pending && !request.fresh) {
      const cached = await pending.catch(() => undefined);
      if (cached?.expiresAt !== undefined && cached.expiresAt - this.now() > REFRESH_EARLY_MS) return cached;
    }
    // Drop only the entry read here: a parallel call may already have started the next mint.
    if (pending && this.cache.tokens.get(key) === pending) this.cache.tokens.delete(key);
    return once(this.cache.tokens, key, () => this.mint({ ...request, org })).catch((error: unknown) => {
      // Every message here is wboard's own and names only the org, the repository, and GitHub's status.
      console.warn("wboard app token:", error instanceof Error ? error.message : "failed");
      throw error;
    });
  }
}
