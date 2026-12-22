import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { AllowlistUnavailable } from "@/core/scm/transient.ts";
import { CONFIG_PERMISSIONS, REVIEW_PERMISSIONS } from "@/github/app-access.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import { FIX_PERMISSIONS } from "@/github/access.ts";
import { watchTokens } from "./fixtures/review-settings.ts";
import { reviewSettingsFor } from "@/github/review-settings.ts";
import { GitHubApp, newAppCache } from "@/github/app-token.ts";
import type { Fetch } from "@/core/fetch.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { ROTATE_BEFORE_MS } from "@/worker/fixer-rotate.ts";
import { fakeApp, testKeys } from "./fixtures/fake-app.ts";
import { fakeGitHub } from "./fixtures/fake-github.ts";
import { MERGING, reviewed } from "./fixtures/review-acting.ts";

const CONFIG: Fetch = async () => new Response("sources:\n  - search: is:open\nmodels:\n  allow: [m]\n");
/** appFix is the fix credential of an App, as the Worker mints it: fresh, for the task's repository alone. */
const appFix = (app: GitHubApp) => ({
  mint: (repo: string) => app.token({ org: "acme", repo, permissions: FIX_PERMISSIONS, fresh: true }),
});
/** fixOf asks the settings' provider for a fixer's credential on a repository, as the review loop does. */
async function fixOf(settings: ReviewSettings, locator = "acme/app") {
  const repo = (await settings.directory.resolve(locator))!;
  return settings.provider.write.access(repo, ["push_branch"]);
}
const appEnv = () => ({ GITHUB_APP_ID: " 6178297 ", GITHUB_APP_PRIVATE_KEY: testKeys().pkcs1 });

describe("review settings with and without the App (#183)", () => {
  let warn: ReturnType<typeof spyOn>;
  beforeEach(() => (warn = spyOn(console, "warn").mockImplementation(() => {})));
  afterEach(() => warn.mockRestore());

  test("without the App, reads use GITHUB_REVIEW_TOKEN or none, and no fixer gets a credential", async () => {
    const fake = fakeApp({ rest: CONFIG });
    for (const env of [{}, { GITHUB_APP_ID: "6178297" }, { GITHUB_APP_PRIVATE_KEY: testKeys().pkcs1 }]) {
      const { fetch, tokenOf } = watchTokens(fake.fetcher);
      const settings = reviewSettingsFor({ ...env, GITHUB_REVIEW_TOKEN: "ro" }, fetch, "acme")!;
      expect(await tokenOf(await settings.reader("app"))).toBe("ro");
      expect(await fixOf(settings)).toMatchObject({ ok: false, refusal: "not_granted" });
      expect(await settings.allowedModels()).toEqual(["m"]);
    }
    expect(fake.mints()).toEqual([]);
  });

  test("with the App, the allowlist and review reads each get a read-only token for their repository", async () => {
    const fake = fakeApp({ rest: CONFIG });
    const { fetch, tokenOf } = watchTokens(fake.fetcher);
    const settings = reviewSettingsFor({ ...appEnv(), GITHUB_REVIEW_TOKEN: "ro" }, fetch, "acme")!;
    expect(await settings.allowedModels()).toEqual(["m"]);
    expect(await tokenOf(await settings.reader("app"))).toMatch(/^ghs_/);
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
    const settings = reviewSettingsFor(appEnv(), fake.fetcher, "acme")!;
    const first = await fixOf(settings);
    const second = await fixOf(settings);
    if (!first.ok || !second.ok) throw new Error("no fix credential");
    expect(first.value.token).not.toBe(second.value.token);
    expect(first.value.expiresAt).toBeGreaterThan(Date.now() + 55 * 60_000);
    expect(first.value.capabilities).toEqual(["push_branch", "open_change", "update_change", "comment"]);
    expect(fake.mints().map((call) => call.body)).toEqual([
      { repositories: ["app"], permissions: FIX_PERMISSIONS },
      { repositories: ["app"], permissions: FIX_PERMISSIONS },
    ]);
    expect(await fixOf(settings, "evil/app")).toMatchObject({ ok: false, refusal: "not_granted" });
    const repo = (await settings.directory.resolve("acme/app"))!;
    for (const caps of [["merge"], ["assign", "comment"]] as const) {
      expect(await settings.provider.write.access(repo, [...caps])).toMatchObject({ ok: false, refusal: "refused" });
    }
    expect(fake.mints()).toHaveLength(2);
  });
});

describe("fixers on App tokens (#183)", () => {
  test("a fixer starts with a repo-scoped App token, and its expiry is on its record", async () => {
    const gh = fakeGitHub();
    const fake = fakeApp({ rest: gh.fetcher });
    const app = new GitHubApp({ appId: "1", privateKey: testKeys().pkcs8, fetch: fake.fetcher }, newAppCache());
    const r = await reviewed({}, { policy: MERGING, ...appFix(app) });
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
    const mint = async () => ({ token: `fix-${++minted}`, expiresAt: clock.at + 3_600_000 });
    const r = await reviewed({}, { policy: MERGING, mint });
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
    const r = await reviewed({}, { policy: MERGING, ...appFix(app) });
    r.say("fake_2", "iterate", "x must be 2");
    await syncOrg(r.deps);
    expect(r.action()).toBeUndefined();
    const refused = fakeApp({ rest: gh.fetcher, mintStatus: 422 });
    const other = new GitHubApp({ appId: "1", privateKey: testKeys().pkcs8, fetch: refused.fetcher }, newAppCache());
    const s = await reviewed({}, { policy: MERGING, ...appFix(other) });
    s.say("fake_2", "iterate", "x must be 2");
    await syncOrg(s.deps);
    expect(s.action()).toMatchObject({ outcome: "human", reason: expect.stringContaining("fix credential") });
    expect(s.action()?.reason).toContain("HTTP 422");
    expect(s.fixers()).toEqual([]);
    warn.mockRestore();
  });
});
