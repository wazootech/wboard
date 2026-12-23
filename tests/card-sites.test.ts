import Anthropic from "@anthropic-ai/sdk";
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { redact } from "@/agent/reason.ts";
import { ourWords } from "@/backend/our-words.ts";
import { githubWords } from "@/core/scm/note.ts";
import { githubAccess } from "@/github/access.ts";
import { orgAllowlist } from "@/github/allowlist.ts";
import { GitHubApp, newAppCache } from "@/github/app-token.ts";
import { cloudStart } from "@/hosted/cloud-start.ts";
import { McpHandler } from "@/mcp/protocol.ts";
import { boardWords } from "@/web/ndjson.ts";
import { handle } from "@/web/server.ts";
import { handleDelegations } from "@/worker/delegations-route.ts";
import { handleOverrides } from "@/worker/override-route.ts";
import { handleRepositories } from "@/worker/repository-route.ts";
import { handleSeals, SEALS_PATH } from "@/worker/seal-route.ts";
import { handleVerdicts, VERDICTS_PATH } from "@/worker/verdict-route.ts";
import { handleWaivers } from "@/worker/waiver-route.ts";
import { handleWaiverSign } from "@/worker/waiver-sign.ts";
import { testKeys } from "./fixtures/fake-app.ts";
import { startWorld } from "./fixtures/start-world.ts";

const RAW = "SQLITE_ERROR: no such table: sessions at org_123";
const broken = () => {
  throw new Error(RAW);
};
const rejected = () => Promise.reject(new Error(RAW));

let logged: ReturnType<typeof spyOn<Console, "error">>;
beforeAll(() => void (logged = spyOn(console, "error").mockImplementation(() => {})));
afterAll(() => logged.mockRestore());

const post = (path: string, body: object = {}) =>
  new Request(`https://p${path}`, { method: "POST", body: JSON.stringify(body) });
const get = (path: string) => new Request(`https://p${path}`);

test("no route of the org's object answers with a storage error's text", async () => {
  const kv = { get: broken, put: broken, delete: broken } as never;
  const answers = [
    handleOverrides(post("/internal/overrides/ws_1", { userId: 42 }), {} as never, {} as never, kv),
    handleWaivers(get("/internal/waivers/?run=ws_1"), { verifiedForRun: broken } as never),
    handleWaiverSign(post(`${SEALS_PATH}ws_1/waive`, { userId: 42 }), {} as never, kv),
    handleVerdicts(get(`${VERDICTS_PATH}?work=acme/app%231`), { forWorkItem: broken } as never, {} as never),
    handleSeals(get(`${SEALS_PATH}seal_1`), { supersededBy: broken } as never, {} as never),
    handleDelegations(get("/internal/delegations/dlg_1"), { get: broken } as never, {} as never),
    handleRepositories(post("/internal/repositories/"), { sql: { exec: broken } } as never, broken as never),
  ];
  for (const answer of await Promise.all(answers)) {
    const body = await answer.text();
    expect(body).not.toContain("SQLITE");
    expect(body).toContain("wboard hit an internal error");
  }
});

test("a failed cloud Start keeps the service's text off the run, and logs it once", async () => {
  const { deps, store } = startWorld();
  deps.adapter.start = rejected;
  logged.mockClear();
  const thrown = await cloudStart(deps, "acme/app#7", "claude-sonnet-5-5").catch((error: unknown) => error);
  expect(ourWords(thrown, "short")).toBe("short");
  expect(store.forTask("acme/app#7")[0]?.reason).not.toContain("SQLITE");
  expect(logged.mock.calls.filter((call) => String(call[1]).includes("SQLITE"))).toHaveLength(1);
});

test("a board that failed to load says so in wboard's words, and a local one says the error", async () => {
  const load = async (words?: typeof boardWords) =>
    (await handle(get("/api/board"), { board: rejected, words })).text();
  expect(await load(boardWords)).toContain("the board could not be read");
  expect(await load(boardWords)).not.toContain("SQLITE");
  expect(await load()).toContain("SQLITE");
});

test("a hosted tool's answer goes through the words it is given", async () => {
  const tool = { name: "t", description: "t", inputSchema: {}, run: rejected };
  const say = (words?: (error: unknown) => string) =>
    new McpHandler([tool as never], "1", words).handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "t" },
    });
  expect(JSON.stringify(await say(() => "ours"))).toContain("ours");
  expect(JSON.stringify(await say())).toContain("SQLITE");
});

test("GitHub's own text is never wrapped as wboard's", async () => {
  const key = ["sk", "proj", "x".repeat(8)].join("-");
  const fetch = () => Promise.reject(new TypeError(`fetch failed for ${key}`));
  const read = await orgAllowlist("leaky", { fetch, token: "t" }).catch((error: Error) => error.message);
  expect(read).toBe(githubWords(new Error("x")));
  const access = githubAccess({
    org: "acme",
    directory: { locatorOf: () => "acme/app" },
    mint: () => Promise.reject(new Error(key)),
  } as never);
  const minted = await access({} as never, ["push_branch"]);
  expect(JSON.stringify(minted)).toContain("GitHub could not be reached");
  expect(JSON.stringify(minted)).not.toContain(key);
  expect(logged.mock.calls.flat().join("\n")).not.toContain(key);
});

test("a failed App token call names GitHub and what to do", async () => {
  const fetcher = () => Promise.reject(new Error("socket hang up"));
  const app = new GitHubApp({ appId: "1", privateKey: testKeys().pkcs1, fetch: fetcher }, newAppCache());
  const error = await app.token({ org: "acme", repo: "app", permissions: {} }).catch((e: unknown) => e);
  expect(ourWords(error, "short")).toContain("GitHub could not be reached; try again shortly");
});

test("Anthropic's usage limit is wboard's own sentence, with the date access returns", () => {
  const said = "You have reached your specified API usage limits. You will regain access on 2026-11-01 at 00:00 UTC.";
  const error = Anthropic.APIError.generate(400, undefined, said, new Headers());
  expect(ourWords(error, "short")).toBe(
    "Anthropic's usage limit is reached until 2026-11-01; an org owner can raise it (HTTP 400)",
  );
});

test("the shared patterns hide the shapes a service's error can carry", () => {
  const secret = "s3cr".repeat(3);
  const pem = ["-----BEGIN", "RSA PRIVATE", "KEY-----\n"].join(" ") + secret;
  for (const text of [
    ["sk", "proj", secret].join("-"),
    `https://ada:${secret}@example.com/x`,
    `?access_token=${secret}&page=2`,
    pem,
  ])
    expect(redact(text)).not.toContain(secret);
});

test("uppercase names are redacted, and each Anthropic refusal names a next step", () => {
  const secret = "s3cr".repeat(3);
  for (const name of ["ACCESS_TOKEN", "PASSWORD"]) expect(redact(`${name}=${secret}`)).not.toContain(secret);
  for (const [status, step] of [
    [409, "try again in a minute"],
    [413, "split the work"],
    [422, "pick another model"],
    [418, "check wboard's log"],
  ] as const)
    expect(ourWords(Anthropic.APIError.generate(status, undefined, "x", new Headers()), "short")).toContain(step);
});
