/**
 * Waits until the npm registry lists a version, so the checks after a publish never ask too early: npm keeps a
 * package's listing for five minutes, and does not fetch it again when the version it wants is not in it.
 *
 *     bun scripts/wait_listed.ts @wazootech/wboard 0.1.2
 */

/** Wait is how long and how often to ask, and how; tests replace the request, the clock and the pause. */
export interface Wait {
  limitMs: number;
  everyMs: number;
  fetch: (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;
  now: () => number;
  sleep: (ms: number) => Promise<unknown>;
  log: (line: string) => void;
}

/** DEFAULTS asks every 30 seconds, for 15 minutes in all. */
export const DEFAULTS: Wait = {
  limitMs: 15 * 60_000,
  everyMs: 30_000,
  fetch,
  now: Date.now,
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  log: (line) => console.log(line),
};

// The listing installers read, asked for afresh so no cache on the way answers with an old one.
const HEADERS = { accept: "application/vnd.npm.install-v1+json", "cache-control": "no-cache" };

/** listed is true when the registry's listing of the package has the version; any failed request is a no. */
async function listed(name: string, version: string, wait: Wait, forMs: number): Promise<boolean> {
  try {
    const init = { headers: HEADERS, signal: AbortSignal.timeout(forMs) };
    const response = await wait.fetch(`https://registry.npmjs.org/${name}`, init);
    if (!response.ok) return false;
    const { versions } = (await response.json()) as { versions?: Record<string, unknown> };
    return Object.hasOwn(versions ?? {}, version);
  } catch {
    return false;
  }
}

/** waitListed answers true once the version is listed, or false when the time is up, hung requests included. */
export async function waitListed(name: string, version: string, wait: Wait = DEFAULTS): Promise<boolean> {
  const end = wait.now() + wait.limitMs;
  // One request gets no longer than the pause between two, nor than the time left.
  for (let left = wait.limitMs; left > 0; left = end - wait.now()) {
    if (await listed(name, version, wait, Math.min(wait.everyMs, left))) return true;
    const pause = Math.min(wait.everyMs, end - wait.now());
    if (pause <= 0) break;
    wait.log(`${name}@${version} is not listed yet; asking again in ${Math.ceil(pause / 1000)} seconds.`);
    await wait.sleep(pause);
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
