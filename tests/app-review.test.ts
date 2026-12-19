import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { AllowlistUnavailable } from "@/backend/review-policy/allowlist.ts";
import { CONFIG_PERMISSIONS, REVIEW_PERMISSIONS } from "@/backend/review-policy/app-access.ts";
import { appFix, FIX_PERMISSIONS, MERGE_PERMISSIONS, orgScoped } from "@/backend/review-policy/credentials.ts";
import { reviewSettingsFor } from "@/backend/review-policy/reviewer.ts";
import { GitHubApp, newAppCache } from "@/github/app-token.ts";
import type { Fetch } from "@/github/client.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { ROTATE_BEFORE_MS } from "@/worker/fixer-rotate.ts";
import { fakeApp, testKeys } from "./fixtures/fake-app.ts";
import { fakeGitHub } from "./fixtures/fake-github.ts";
import { MERGING, reviewed } from "./fixtures/review-acting.ts";
import { TASK } from "./fixtures/review-world.ts";

const CONFIG: Fetch = async () => new Response("sources:\n  - search: is:open\nmodels:\n  allow: [m]\n");
const appEnv = () => ({ GITHUB_APP_ID: " 6178297 ", GITHUB_APP_PRIVATE_KEY: testKeys().pkcs1 });

describe("review settings with and without the App (#183)", () => {
  let warn: ReturnType<typeof spyOn>;
  beforeEach(() => (warn = spyOn(console, "warn").mockImplementation(() => {})));
  afterEach(() => warn.mockRestore());

  test("without the App, reads use GITHUB_REVIEW_TOKEN or none, and no fixer gets a credential", async () => {
    const fake = fakeApp({ rest: CONFIG });
    for (const env of [{}, { GITHUB_APP_ID: "6178297" }, { GITHUB_APP_PRIVATE_KEY: testKeys().pkcs1 }]) {
      const settings = reviewSettingsFor({ ...env, GITHUB_REVIEW_TOKEN: "ro" }, fake.fetcher, "acme")!;
      expect(settings.token).toBe("ro");
      expect(settings.readToken).toBeUndefined();
      expect(settings.fix).toBeUndefined();
      expect(await settings.allowedModels()).toEqual(["m"]);
    }
    expect(fake.mints()).toEqual([]);
  });

  test("with the App, the allowlist and review reads each get a read-only token for their repository", async () => {
    const fake = fakeApp({ rest: CONFIG });
    const settings = reviewSettingsFor({ ...appEnv(), GITHUB_REVIEW_TOKEN: "ro" }, fake.fetcher, "acme")!;
    expect(settings.token).toBeUndefined();
    expect(await settings.allowedModels()).toEqual(["m"]);
    expect(await settings.readToken!("app")).toMatch(/^ghs_/);
    expect(fake.mints().map((call) => call.body)).toEqual([
      { repositories: [".github"], permissions: CONFIG_PERMISSIONS },
      { repositories: ["app"], permissions: REVIEW_PERMISSIONS },
    ]);
  });

  test("a transient mint failure for the allowlist is a retry; a refusal is final", async () => {
    const limited = reviewSettingsFor(appEnv(), fakeApp({ mintStatus: 429 }).fetcher, "acme-1")!;
    expect(await limited.allowedModels().catch((e: unknown) => e)).toBeInstanceOf(AllowlistUnavailable);
    const refused = reviewSettingsFor(appEnv(), fakeApp({ installStatus: 404 }).fetcher, "acme-2")!;
    const error = await refused.allowedModels().catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(AllowlistUnavailable);
    expect((error as Error).message).toContain("find its installation on acme-2");
  });

  test("a fixer's token is fresh, for the task's repository only, and a task outside the org gets nothing", async () => {
    const fake = fakeApp();
    const fix = reviewSettingsFor(appEnv(), fake.fetcher, "acme")!.fix!;
    const first = await fix.access(TASK);
    const second = await fix.access(TASK);
    expect(first?.token).not.toBe(second?.token);
    expect(first?.expiresAt).toBeGreaterThan(Date.now() + 55 * 60_000);
    expect(fake.mints().map((call) => call.body)).toEqual([
      { repositories: ["app"], permissions: FIX_PERMISSIONS },
      { repositories: ["app"], permissions: FIX_PERMISSIONS },
    ]);
    expect(await fix.access("evil/app#7")).toBeUndefined();
    expect(fake.mints()).toHaveLength(2);
  });

  test("with the merge App, merging uses its repo-scoped token, not the merge secret (#157)", async () => {
    const fake = fakeApp();
    const mergeEnv = { GITHUB_MERGE_APP_ID: "4242", GITHUB_MERGE_APP_PRIVATE_KEY: testKeys().pkcs8 };
    const env = { ...appEnv(), ...mergeEnv, GITHUB_MERGE_TOKEN_ACME: "secret" };
    const merge = reviewSettingsFor(env, fake.fetcher, "acme")!.merge!;
    expect((await merge.access(TASK))?.token).toMatch(/^ghs_/);
    expect(fake.mints().map((call) => call.body)).toEqual([{ repositories: ["app"], permissions: MERGE_PERMISSIONS }]);
    expect(await merge.access("evil/app#7")).toBeUndefined();
    const half = { GITHUB_MERGE_APP_ID: "4242", GITHUB_MERGE_TOKEN_ACME: "secret" };
    expect(await reviewSettingsFor(half, fake.fetcher, "acme")!.merge!.access(TASK)).toEqual({ token: "secret" });
  });
});

describe("fixers on App tokens (#183)", () => {
  test("a fixer starts with a repo-scoped App token, and its expiry is on its record", async () => {
    const gh = fakeGitHub();
    const fake = fakeApp({ rest: gh.fetcher });
    const app = new GitHubApp({ appId: "1", privateKey: testKeys().pkcs8, fetch: fake.fetcher }, newAppCache());
    const r = await reviewed({}, { policy: MERGING, fix: appFix(app, "acme") });
    r.say("fake_2", "iterate", "x must be 2");
    await syncOrg(r.deps);
    const fixer = r.fixers()[0]!;
    expect(r.adapter.sessions.get(fixer.nativeId)?.spec.github?.token).toBe("ghs_1");
    expect(fake.mints()[0]?.body).toEqual({ repositories: ["app"], permissions: FIX_PERMISSIONS });
    expect(fixer.githubExpiresAt).toBeGreaterThan(Date.now());
  });

  test("a live fixer gets a fresh token through rotateGitHub before its own expires, and not before", async () => {
    let minted = 0;
    const clock = { at: 0 };
    const fix = orgScoped("acme", async () => ({ token: `fix-${++minted}`, expiresAt: clock.at + 3_600_000 }));
    const r = await reviewed({}, { policy: MERGING, fix });
    clock.at = r.now.at;
    r.say("fake_2", "iterate", "x must be 2");
    clock.at = r.now.at;
    await syncOrg(r.deps);
    const fixer = r.fixers()[0]!;
    const native = () => r.adapter.sessions.get(fixer.nativeId)!;
    native().status = { state: "running" };
    expect(native().github?.token).toBe("fix-1");
    r.now.at = fixer.githubExpiresAt! - ROTATE_BEFORE_MS - 1;
    await syncOrg(r.deps);
    expect(native().github?.token).toBe("fix-1");
    r.now.at += 2;
    clock.at = r.now.at;
    await syncOrg(r.deps);
    expect(native().github?.token).toBe("fix-2");
    expect(r.store.get(fixer.id)?.githubExpiresAt).toBe(clock.at + 3_600_000);
    await syncOrg(r.deps);
    expect(native().github?.token).toBe("fix-2");
  });

  test("a transient failure to mint a fixer's token waits for a later tick; a refusal goes to a person", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const gh = fakeGitHub();
    const limited = fakeApp({ rest: gh.fetcher, mintStatus: 503 });
    const app = new GitHubApp({ appId: "1", privateKey: testKeys().pkcs8, fetch: limited.fetcher }, newAppCache());
    const r = await reviewed({}, { policy: MERGING, fix: appFix(app, "acme") });
    r.say("fake_2", "iterate", "x must be 2");
    await syncOrg(r.deps);
    expect(r.action()).toBeUndefined();
    const refused = fakeApp({ rest: gh.fetcher, mintStatus: 422 });
    const other = new GitHubApp({ appId: "1", privateKey: testKeys().pkcs8, fetch: refused.fetcher }, newAppCache());
    const s = await reviewed({}, { policy: MERGING, fix: appFix(other, "acme") });
    s.say("fake_2", "iterate", "x must be 2");
    await syncOrg(s.deps);
    expect(s.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("fix credential") });
    expect(s.action()?.reason).toContain("HTTP 422");
    expect(s.fixers()).toEqual([]);
    warn.mockRestore();
  });
});
