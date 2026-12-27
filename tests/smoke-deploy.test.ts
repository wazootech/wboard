import { expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Fetch } from "@/core/fetch.ts";
import { createHosted, type HostedEnv } from "@/hosted/index.ts";
import { handlePresence } from "@/presence/router.ts";
import { RunnerRegistry } from "@/presence/runners.ts";
import { PresenceStore } from "@/presence/store.ts";
import { routeToOrg } from "@/worker/route.ts";

type Target = { base: string; org: string; task: string };
const { parseTarget, smokeDeploy } = (await import(resolve("scripts/smoke_deploy.ts"))) as {
  parseTarget: (args: string[]) => Target;
  smokeDeploy: (target: Target, token: string, fetcher: Fetch, print: (line: string) => void) => Promise<boolean>;
};

const SECRETS = { GITHUB_CLIENT_ID: "Iv1.smoke", GITHUB_CLIENT_SECRET: "smoke", SESSION_SECRET: "ab".repeat(32) };
const BASE = "https://board.example";
const TARGET = { base: BASE, org: "acme", task: "acme/app#7" };
const MINE = { task: TARGET.task, session: "work", harness: "claude", activity: "claimed" } as const;

/** Break may answer a request itself; `real` is what the Worker would answer. */
type Break = (request: Request, real: () => Promise<Response>) => Promise<Response> | undefined;

function deploy(options: { env?: HostedEnv; orgs?: string[]; broken?: Break } = {}) {
  const store = new PresenceStore();
  const sent: Request[] = [];
  const lines: string[] = [];
  const verify = async (token: string) => (token === "t-ada" ? "ada" : undefined);
  const hub = { store, runners: new RunnerRegistry(), verify, broadcast: () => {} };
  const presence = { fetch: (request: Request) => handlePresence(request, hub) };
  const orgs = new Set(options.orgs ?? ["acme"]);
  const fetcher: Fetch = async (input, init) => {
    const request = new Request(input, init);
    sent.push(request);
    const real = async () => {
      const hosted = await createHosted(
        options.env ?? SECRETS,
        orgs,
        () => presence,
        () => presence,
      );
      return routeToOrg(request, orgs, (_org, inner) => presence.fetch(inner), hosted);
    };
    return options.broken?.(request, real) ?? real();
  };
  const run = (token = "t-ada") => smokeDeploy(TARGET, token, fetcher, (line) => lines.push(line));
  return { store, sent, lines, run, said: () => lines.join("\n") };
}

test("a good deploy passes, and the claim is gone", async () => {
  const { store, sent, lines, run } = deploy();
  expect(await run()).toBe(true);
  expect(lines.map((line) => line.slice(0, 4))).toEqual(["ok  ", "ok  ", "ok  ", "ok  "]);
  expect(store.all()).toEqual([]);
  const puts = sent.filter((request) => request.method === "PUT").map((request) => new URL(request.url).pathname);
  expect(puts).toEqual(["/acme/v1/presence/acme/app/7"]);
  expect(sent.every((request) => request.redirect === "manual" && request.url.startsWith(`${BASE}/`))).toBe(true);
});

test("a deploy that is not up stops at healthz, before the token is sent", async () => {
  const { sent, run, said } = deploy({ broken: async () => new Response("nope", { status: 530 }) });
  expect(await run()).toBe(false);
  expect(said()).toContain("HTTP 530");
  expect(sent.some((request) => request.headers.has("authorization"))).toBe(false);
});

test("missing sign-in secrets fail the run, and the claim is still checked", async () => {
  const { run, said } = deploy({ env: {} });
  expect(await run()).toBe(false);
  expect(said()).toContain("sign-in secrets are missing");
  expect(said()).toContain("ok    claim and release");
});

test("a sign-in that returns to another address fails", async () => {
  const location =
    "https://github.com/login/oauth/authorize?client_id=x&redirect_uri=https://other.example/auth/callback";
  const { run, said } = deploy({
    broken: (request) =>
      request.url.includes("/auth/login")
        ? Promise.resolve(new Response(null, { status: 302, headers: { location } }))
        : undefined,
  });
  expect(await run()).toBe(false);
  expect(said()).toContain(`back to ${BASE}/auth/callback`);
});

test("an org the Worker does not serve is named", async () => {
  const { run, said } = deploy({ orgs: ["other"] });
  expect(await run()).toBe(false);
  expect(said()).toContain("there is no sign-in for acme");
});

test("a refused token fails and is never printed, even when the server repeats it", async () => {
  const { run, said } = deploy({
    broken: (request) =>
      request.url.endsWith("/whoami")
        ? Promise.resolve(Response.json({ error: "no t-secret here" }, { status: 401 }))
        : undefined,
  });
  expect(await run("t-secret")).toBe(false);
  expect(said()).toContain("HTTP 401 no [token] here");
  expect(said()).not.toContain("t-secret");
});

test("a work item that is already held is left alone, even when you hold it", async () => {
  const { store, run, said } = deploy();
  store.put("ada", MINE);
  expect(await run()).toBe(false);
  expect(said()).toContain("already held by ada. Name another work item.");
  expect(store.all().map((record) => record.session)).toEqual(["work"]);
});

test("a claim whose answer is lost is released", async () => {
  const { store, run, said } = deploy({
    broken: (request, real) =>
      request.method === "PUT" ? real().then(() => Promise.reject(new Error("timed out"))) : undefined,
  });
  expect(await run()).toBe(false);
  expect(said()).toContain("timed out");
  expect(store.all()).toEqual([]);
});

test("a claim that was never made does not release your other claim", async () => {
  const { store, sent, run } = deploy({
    broken: (request) => (request.method === "PUT" ? Promise.resolve(new Response(null, { status: 500 })) : undefined),
  });
  store.put("ada", MINE);
  expect(await run()).toBe(false);
  expect(sent.some((request) => request.method === "DELETE")).toBe(false);
  expect(store.all()).toHaveLength(1);
});

test("one failed release is tried again, and a lasting failure says the claim may remain", async () => {
  const failing = (times: number): Break => {
    let left = times;
    return (request) =>
      request.method === "DELETE" && left-- > 0 ? Promise.resolve(new Response(null, { status: 500 })) : undefined;
  };
  const once = deploy({ broken: failing(1) });
  expect(await once.run()).toBe(true);
  expect(once.store.all()).toEqual([]);
  const always = deploy({ broken: failing(9) });
  expect(await always.run()).toBe(false);
  expect(always.said()).toContain("acme/app#7 may still be held; the claim ends by itself within 10 minutes");
});

test("the command line takes only an https address or localhost, an org and a work item", () => {
  expect(parseTarget([`${BASE}/`, "Acme", "Acme/App#7"])).toEqual(TARGET);
  expect(parseTarget(["http://127.0.0.1:4900", "acme", "acme/app#7"]).base).toBe("http://127.0.0.1:4900");
  expect(() => parseTarget(["http://board.example", "acme", "acme/app#7"])).toThrow("https://");
  expect(() => parseTarget(["http://localhost.evil.example", "acme", "acme/app#7"])).toThrow("https://");
  expect(() => parseTarget([`${BASE}/acme`, "acme", "acme/app#7"])).toThrow("without a path");
  expect(() => parseTarget(["https://me:pw@board.example", "acme", "acme/app#7"])).toThrow("without a path");
  expect(() => parseTarget([BASE, "acme"])).toThrow("usage:");
  expect(() => parseTarget([BASE, "acme", "7"])).toThrow("usage:");
});
