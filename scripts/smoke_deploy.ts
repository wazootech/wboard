/**
 * smoke_deploy.ts checks a real wboard deploy: it is up, GitHub sign-in is set up, and one claim and release work.
 * It claims only the work item you name, under a session of its own, and changes nothing on GitHub.
 *
 * Run with `bun run smoke:deploy https://<host> <org> <owner>/<repo>#<number>` from the repository root.
 */

import { randomUUID } from "node:crypto";
import process from "node:process";
import type { Fetch } from "@/core/fetch.ts";
import { parseTaskId } from "@/core/task.ts";
import { githubToken } from "@/github/client.ts";
import { createPresenceClient, type PresenceClient, PresenceError } from "@/presence/client.ts";

const USAGE = "usage: bun run smoke:deploy https://<host> <org> <owner>/<repo>#<number>";
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);
const AUTHORIZE = "https://github.com/login/oauth/authorize";

/** SmokeTarget is the deploy to check and the work item to claim on it. */
export interface SmokeTarget {
  /** base is the deploy's origin, such as `https://wboard.example.com`. */
  base: string;
  org: string;
  /** task is a work item ID, `owner/repo#123`. */
  task: string;
}

/** parseTarget checks the command line. It refuses any address the token must not be sent to. */
export function parseTarget(args: string[]): SmokeTarget {
  const [address = "", org = "", item = ""] = args;
  const url = URL.canParse(address) ? new URL(address) : undefined;
  const task = parseTaskId(item)?.id;
  if (args.length !== 3 || !url || !task || !/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(org)) throw new Error(USAGE);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOCAL.has(url.hostname))) {
    throw new Error("the address must start with https:// (http:// only for localhost)");
  }
  if (url.href !== `${url.origin}/`) throw new Error(`give the address alone, without a path: ${url.origin}`);
  return { base: url.origin, org: org.toLowerCase(), task };
}

/** guarded never follows a redirect, so the token reaches only the given server, and never waits past 15 seconds. */
const guarded =
  (fetcher: Fetch): Fetch =>
  (input, init) =>
    fetcher(input, { ...init, redirect: "manual", signal: AbortSignal.timeout(15_000) });

async function checkHealth(base: string, fetcher: Fetch): Promise<void> {
  const response = await fetcher(`${base}/healthz`, {});
  if (response.status !== 200 || (await response.text()) !== "ok") {
    throw new Error(`/healthz answered HTTP ${response.status}, not "ok". Is this the Worker's address?`);
  }
}

async function checkSignIn({ base, org }: SmokeTarget, fetcher: Fetch): Promise<void> {
  const { status, headers } = await fetcher(`${base}/auth/login?org=${org}`, {});
  if (status === 503) throw new Error("the Worker's sign-in secrets are missing or SESSION_SECRET is not 32 bytes");
  if (status === 404) throw new Error(`there is no sign-in for ${org}. Is it in ORGS in wrangler.jsonc?`);
  const location = headers.get("location") ?? "";
  const query = new URLSearchParams(location.split("?")[1]);
  const callback = `${base}/auth/callback`;
  if (!location.startsWith(`${AUTHORIZE}?`) || !query.get("client_id") || query.get("redirect_uri") !== callback) {
    throw new Error(
      `/auth/login answered HTTP ${status} without sending the browser to GitHub and back to ${callback}`,
    );
  }
}

/** cleanUp releases the claim only while `session` holds it: a release by name alone could end another claim of yours. */
async function cleanUp(client: PresenceClient, task: string, session: string): Promise<void> {
  const ours = async () => (await client.list()).some((held) => held.task === task && held.session === session);
  if (!(await ours())) return;
  await client.release(task, session);
  if (await ours()) throw new Error("the server still lists the claim after its release");
}

async function claimAndRelease(client: PresenceClient, task: string): Promise<void> {
  const session = `smoke-${randomUUID()}`;
  let failure: unknown;
  try {
    await client.put({ task, session, harness: "smoke", activity: "claimed", note: "checking this deploy" });
    if (!(await client.list()).some((held) => held.session === session)) {
      throw new Error("the claim was accepted, but the server does not list it");
    }
  } catch (error) {
    // Someone else holds it, so nothing of ours is there to release.
    if (error instanceof PresenceError && error.holder) throw new Error(`${error.message}. Name another work item.`);
    failure = error;
  }
  // A claim whose answer was lost may still have been made, so this also runs after a failure.
  const clean = () => cleanUp(client, task, session);
  await clean()
    .catch(clean)
    .catch((error: unknown) => {
      const why = [failure, error].filter(Boolean).map(reason).join("; then ");
      throw new Error(`${why}. ${task} may still be held; the claim ends by itself within 10 minutes`);
    });
  if (failure) throw failure;
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** smokeDeploy runs every check it can, prints one line for each, and says whether all passed. */
export async function smokeDeploy(
  target: SmokeTarget,
  token: string,
  fetcher: Fetch = fetch,
  print: (line: string) => void = console.log,
): Promise<boolean> {
  const send = guarded(fetcher);
  const client = createPresenceClient(`${target.base}/${target.org}`, token, send);
  const step = async (name: string, check: () => Promise<unknown>): Promise<boolean> => {
    try {
      await check();
      print(`ok    ${name}`);
      return true;
    } catch (error) {
      print(`FAIL  ${name}: ${reason(error).replaceAll(token, "[token]")}`);
      return false;
    }
  };
  if (!(await step("healthz", () => checkHealth(target.base, send)))) return false;
  const signIn = await step("GitHub sign-in is set up", () => checkSignIn(target, send));
  if (!(await step(`your token is accepted for ${target.org}`, () => client.whoami()))) return false;
  return (await step(`claim and release ${target.task}`, () => claimAndRelease(client, target.task))) && signIn;
}

if (import.meta.main) {
  // Ctrl+C waits for the release. Every request has a time limit, so this ends.
  process.on("SIGINT", () => console.error("finishing, so that no claim is left behind"));
  try {
    process.exitCode = (await smokeDeploy(parseTarget(process.argv.slice(2)), githubToken())) ? 0 : 1;
  } catch (error) {
    console.error(reason(error));
    process.exitCode = 1;
  }
}
