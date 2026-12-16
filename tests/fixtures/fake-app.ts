import { generateKeyPairSync } from "node:crypto";
import type { Fetch } from "@/github/client.ts";

/** TestKeys is a generated RSA key in both PEM forms the Worker accepts, and its public key to verify with. */
export interface TestKeys {
  pkcs1: string;
  pkcs8: string;
  spki: string;
}

let keys: TestKeys | undefined;

/** testKeys generates one 2048-bit RSA key per test run. It is a test key and signs nothing real. */
export function testKeys(): TestKeys {
  if (keys) return keys;
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  keys = {
    pkcs1: pair.privateKey.export({ type: "pkcs1", format: "pem" }).toString(),
    pkcs8: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    spki: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
  return keys;
}

/** AppCall is one request the fake App API got, with its JSON body when it had one. */
export interface AppCall {
  method: string;
  path: string;
  authorization?: string;
  body?: Record<string, unknown>;
}

/** FakeAppOptions shapes the fake App API's answers. */
export interface FakeAppOptions {
  /** installStatus answers the installation lookup with this status instead. */
  installStatus?: number;
  /** mintStatus answers a mint with this status instead. */
  mintStatus?: number;
  /** now is the clock the fake's `expires_at` counts from; an hour after it. */
  now?: () => number;
  /** rest answers every other request, as GitHub's repository API. */
  rest?: Fetch;
}

/** INSTALLATION is the fake org's installation ID. */
export const INSTALLATION = 191917080;

/** fakeApp is a fake of GitHub's App endpoints: installation lookup and token minting, counting tokens `ghs_1`, ... */
export function fakeApp(options: FakeAppOptions = {}) {
  const calls: AppCall[] = [];
  let minted = 0;
  const now = options.now ?? Date.now;
  const fetcher: Fetch = async (url, init) => {
    const path = new URL(url).pathname;
    const headers = new Headers(init.headers);
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    const method = init.method ?? "GET";
    const call: AppCall = {
      method,
      path,
      ...(headers.get("authorization") && { authorization: headers.get("authorization")! }),
      ...(body && { body }),
    };
    if (/^\/orgs\/[^/]+\/installation$/.test(path)) {
      calls.push(call);
      if (options.installStatus) return new Response("{}", { status: options.installStatus });
      return Response.json({ id: INSTALLATION });
    }
    if (path === `/app/installations/${INSTALLATION}/access_tokens` && method === "POST") {
      calls.push(call);
      if (options.mintStatus) return new Response('{"message":"no"}', { status: options.mintStatus });
      minted++;
      return Response.json(
        { token: `ghs_${minted}`, expires_at: new Date(now() + 3_600_000).toISOString() },
        { status: 201 },
      );
    }
    if (options.rest) return options.rest(url, init);
    return new Response("not found", { status: 404 });
  };
  const mints = () => calls.filter((call) => call.method === "POST");
  return { calls, fetcher, mints };
}
