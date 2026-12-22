import { expect, test } from "bun:test";
import { cachedFactory, FACTORY_TTL_MS } from "@/hosted/factory-cache.ts";
import type { FactoryRead } from "@/factory/types.ts";
import type { Fetch } from "@/core/fetch.ts";
import { readFactory } from "@/github/factory-read.ts";
import { hostedRoles, hostedStamp, type StampDeps } from "@/hosted/hosted-stamp.ts";
import { keyedCache } from "@/web/cache.ts";

const fresh = (now: () => number = () => 0) => keyedCache<FactoryRead>(FACTORY_TTL_MS, now);

test("a read is reused for 60 seconds per person and repository, never across people", async () => {
  let calls = 0;
  let t = 0;
  const read = async () => {
    calls++;
    return { found: false } as const;
  };
  const cache = fresh(() => t);
  const a = cachedFactory("token-a", read, cache);
  const b = cachedFactory("token-b", read, cache);
  await a("o/r");
  await a("o/r");
  expect(calls).toBe(1);
  await b("o/r");
  await a("o/other");
  expect(calls).toBe(3);
  t = FACTORY_TTL_MS + 1;
  await a("o/r");
  expect(calls).toBe(4);
});

test("a failed read is not kept", async () => {
  let calls = 0;
  const a = cachedFactory(
    "token-c",
    async () => {
      calls++;
      throw new Error("down");
    },
    fresh(),
  );
  await expect(a("o/r")).rejects.toThrow();
  await expect(a("o/r")).rejects.toThrow();
  expect(calls).toBe(2);
});

test("overlapping calls each run their own read", async () => {
  let calls = 0;
  const a = cachedFactory(
    "token-d",
    async () => {
      calls++;
      return { found: false } as const;
    },
    fresh(),
  );
  await Promise.all([a("o/r"), a("o/r")]);
  expect(calls).toBe(2);
});

test("hostedStamp reuses a person's read, and another person's token reads again", async () => {
  const probes: string[] = [];
  const fetcher = (async (url: string, init?: { headers?: Record<string, string> }) => {
    if (url.endsWith("/contents/wboard.yml")) return new Response("sources:\n  - project: 1\n");
    if (url.endsWith("/contents/factory.yaml")) {
      probes.push(String(init?.headers?.authorization));
      return new Response("", { status: 404 });
    }
    return Response.json({ default_branch: "main" });
  }) as Fetch;
  const stampFor = (token: string) =>
    hostedStamp({
      org: "cache-org",
      session: { accessToken: token },
      fetch: fetcher,
      factory: true,
      readFactory: (repo) => readFactory(repo, token, fetcher),
    });
  await stampFor("token-a")("acme/app#1");
  await stampFor("token-a")("acme/app#2");
  expect(probes).toEqual(["bearer token-a"]);
  await stampFor("token-b")("acme/app#1");
  expect(probes).toEqual(["bearer token-a", "bearer token-b"]);
});

const hosted = (token: string, factory: boolean | undefined, reads: string[]): StampDeps => ({
  org: "cache-org",
  session: { accessToken: token },
  fetch: (async () => new Response("sources:\n  - project: 1\n")) as Fetch,
  ...(factory !== undefined && { factory }),
  readFactory: async (repo) => (reads.push(repo), { found: false }),
});

test("with the factory switch unset or off, no factory is read and no role lookup exists (#365)", async () => {
  for (const factory of [undefined, false]) {
    const reads: string[] = [];
    await hostedStamp(hosted("token-off", factory, reads))("acme/app#1");
    expect(hostedRoles(hosted("token-off", factory, reads))).toBeUndefined();
    expect(reads).toEqual([]);
  }
});

test("the role list reuses a person's factory read (#365)", async () => {
  const reads: string[] = [];
  const roles = hostedRoles(hosted("token-roles", true, reads))!;
  await roles.roles("acme/app#1");
  await roles.roles("acme/app#2");
  expect(reads).toEqual(["acme/app"]);
});
