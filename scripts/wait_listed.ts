/**
 * Waits until the npm registry lists a version, so the checks after a publish never ask too early: npm keeps a
 * package's listing for five minutes, and does not fetch it again when the version it wants is not in it.
 *
 *     bun scripts/wait_listed.ts @wazootech/wboard 0.1.2
 */

/** Wait is how often and how long to ask, and how; tests replace the request and the pause. */
export interface Wait {
  tries: number;
  everyMs: number;
  fetch: (url: string, init: { headers: Record<string, string> }) => Promise<Response>;
  sleep: (ms: number) => Promise<unknown>;
  log: (line: string) => void;
}

/** DEFAULTS asks every 30 seconds for 15 minutes. */
export const DEFAULTS: Wait = {
  tries: 31,
  everyMs: 30_000,
  fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) }),
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  log: (line) => console.log(line),
};

// The listing installers read, asked for afresh so no cache on the way answers with an old one.
const HEADERS = { accept: "application/vnd.npm.install-v1+json", "cache-control": "no-cache" };

/** listed is true when the registry's listing of the package has the version; any failed request is a no. */
async function listed(name: string, version: string, wait: Wait): Promise<boolean> {
  try {
    const response = await wait.fetch(`https://registry.npmjs.org/${name}`, { headers: HEADERS });
    if (!response.ok) return false;
    const { versions } = (await response.json()) as { versions?: Record<string, unknown> };
    return Object.hasOwn(versions ?? {}, version);
  } catch {
    return false;
  }
}

/** waitListed answers true once the version is listed, or false when every try is spent. */
export async function waitListed(name: string, version: string, wait: Wait = DEFAULTS): Promise<boolean> {
  for (let attempt = 1; attempt <= wait.tries; attempt++) {
    if (await listed(name, version, wait)) return true;
    if (attempt < wait.tries) {
      wait.log(`${name}@${version} is not listed yet; asking again in ${wait.everyMs / 1000} seconds.`);
      await wait.sleep(wait.everyMs);
    }
  }
  return false;
}

if (import.meta.main) {
  const [name, version] = process.argv.slice(2);
  if (!name || !version) throw new Error("usage: wait_listed.ts name version");
  if (await waitListed(name, version)) console.log(`${name}@${version} is listed.`);
  else {
    console.error(`::error::${name}@${version} is not listed yet: the registry did not list it within 15 minutes.`);
    process.exit(1);
  }
}
