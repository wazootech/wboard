import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { isTransient } from "@/core/scm/transient.ts";
import { appClaims, importAppKey, pkcs8FromPem, signAppJwt } from "@/github/app-jwt.ts";
import { GitHubApp, newAppCache, REFRESH_EARLY_MS } from "@/github/app-token.ts";
import { fakeApp, INSTALLATION, testKeys } from "./fixtures/fake-app.ts";

const APP_ID = "6178297";
const NOW = Date.parse("2026-12-16T12:00:00Z");
const READ = { contents: "read", pull_requests: "read" } as const;

const decode = (part: string) =>
  JSON.parse(atob(part.replaceAll("-", "+").replaceAll("_", "/"))) as Record<string, unknown>;
const bytes = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** verifies checks a JWT's RS256 signature with the test key's public half. */
async function verifies(jwt: string): Promise<boolean> {
  const spki = bytes(
    testKeys()
      .spki.replace(/-----[^-]+-----/g, "")
      .replace(/\s+/g, ""),
  );
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("spki", spki, algorithm, false, ["verify"]);
  const [head, body, signature] = jwt.split(".");
  const sig = bytes(
    signature!.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (signature!.length % 4)) % 4),
  );
  return crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sig, new TextEncoder().encode(`${head}.${body}`));
}

describe("the App JWT (#183)", () => {
  test("is RS256 with the App ID as issuer, backdated a minute, and lasting at most 9 minutes", async () => {
    const key = await importAppKey(testKeys().pkcs8);
    const jwt = await signAppJwt(APP_ID, key, NOW);
    const [head, body] = jwt.split(".");
    expect(decode(head!)).toEqual({ alg: "RS256", typ: "JWT" });
    const claims = decode(body!);
    expect(claims).toEqual({ iss: APP_ID, iat: NOW / 1000 - 60, exp: NOW / 1000 - 60 + 540 });
    expect(Number(claims.exp) - NOW / 1000).toBeLessThanOrEqual(9 * 60);
    expect(await verifies(jwt)).toBe(true);
  });

  test("a PKCS#1 key, as GitHub hands it out, signs the same as its PKCS#8 form", async () => {
    const { pkcs1, pkcs8 } = testKeys();
    expect(pkcs1).toContain("BEGIN RSA PRIVATE KEY");
    expect(pkcs8FromPem(pkcs1)).toEqual(pkcs8FromPem(pkcs8));
    const jwt = await signAppJwt(APP_ID, await importAppKey(pkcs1), NOW);
    expect(await verifies(jwt)).toBe(true);
  });

  test("a key pasted with \\n escapes, CRLF, or quotes still imports", async () => {
    const { pkcs1 } = testKeys();
    for (const pasted of [pkcs1.replaceAll("\n", "\\n"), pkcs1.replaceAll("\n", "\r\n"), `"${pkcs1.trim()}"`]) {
      expect(await verifies(await signAppJwt(APP_ID, await importAppKey(pasted), NOW))).toBe(true);
    }
  });

  test("a bad key fails with a message that names the secret, never its value", async () => {
    const body = testKeys().pkcs8.split("\n")[1]!;
    const broken = `-----BEGIN PRIVATE KEY-----\n${body.slice(0, 40)}\n-----END PRIVATE KEY-----`;
    for (const secret of ["not a key", broken]) {
      const error = await importAppKey(secret).then(
        () => undefined,
        (e: unknown) => e as Error,
      );
      expect(error?.message).toContain("GITHUB_APP_PRIVATE_KEY");
      expect(error?.message).not.toContain(body.slice(0, 20));
    }
    expect(appClaims("1", NOW).exp - appClaims("1", NOW).iat).toBe(540);
  });
});

describe("minting installation tokens (#183)", () => {
  let clock = NOW;
  let warn: ReturnType<typeof spyOn>;
  beforeEach(() => {
    clock = NOW;
    warn = spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());
  const appWith = (fake: ReturnType<typeof fakeApp>, key = testKeys().pkcs1) =>
    new GitHubApp({ appId: APP_ID, privateKey: key, fetch: fake.fetcher, now: () => clock }, newAppCache());

  test("no call waits on one still in flight, which on Workers may belong to a request that has ended", async () => {
    const fake = fakeApp({ now: () => clock });
    let calls = 0;
    // The first call to GitHub never settles.
    const fetcher: typeof fake.fetcher = (url, init) =>
      calls++ ? fake.fetcher(url, init) : new Promise<Response>(() => {});
    const app = appWith({ ...fake, fetcher });
    const read = () => app.token({ org: "acme", repo: "app", permissions: READ });
    void read();
    await Bun.sleep(20);
    expect((await read()).token).toBe("ghs_1");
  });

  test("finds the org's installation with the JWT, then mints for one repository with only the asked permissions", async () => {
    const fake = fakeApp({ now: () => clock });
    const access = await appWith(fake).token({ org: "Acme", repo: "app", permissions: READ });
    expect(access).toEqual({ token: "ghs_1", expiresAt: clock + 3_600_000 });
    expect(fake.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "GET /orgs/acme/installation",
      `POST /app/installations/${INSTALLATION}/access_tokens`,
    ]);
    expect(fake.mints()[0]?.body).toEqual({ repositories: ["app"], permissions: READ });
    const jwt = fake.calls[0]!.authorization!.replace(/^bearer /, "");
    expect(decode(jwt.split(".")[1]!).iss).toBe(APP_ID);
    expect(await verifies(jwt)).toBe(true);
  });

  test("caches per repository and permission set, and mints again 5 minutes before expiry", async () => {
    const fake = fakeApp({ now: () => clock });
    const app = appWith(fake);
    const read = (repo = "app", permissions: Record<string, "read" | "write"> = READ) =>
      app.token({ org: "acme", repo, permissions });
    expect([await read(), await read()].map((a) => a.token)).toEqual(["ghs_1", "ghs_1"]);
    expect((await read("app", { pull_requests: "read", contents: "read" })).token).toBe("ghs_1");
    expect((await read("other")).token).toBe("ghs_2");
    expect((await read("app", { contents: "write" })).token).toBe("ghs_3");
    clock += 3_600_000 - REFRESH_EARLY_MS - 1;
    expect((await read()).token).toBe("ghs_1");
    clock += 2;
    expect((await read()).token).toBe("ghs_4");
    expect(fake.calls.filter((call) => call.method === "GET")).toHaveLength(1);
    const fresh = await app.token({ org: "acme", repo: "app", permissions: READ, fresh: true });
    expect(fresh.token).toBe("ghs_5");
  });

  test("a failed mint names the org, repo and status, never the key, the JWT or a token, and retries next time", async () => {
    for (const [option, status, transient] of [
      ["installStatus", 404, false],
      ["mintStatus", 422, false],
      ["mintStatus", 401, false],
      ["mintStatus", 403, true],
      ["mintStatus", 503, true],
    ] as const) {
      const fake = fakeApp({ [option]: status });
      const error = await appWith(fake)
        .token({ org: "acme", repo: "app", permissions: READ })
        .then(
          () => undefined,
          (e: unknown) => e as Error,
        );
      expect(error?.message).toContain(`HTTP ${status}`);
      expect(isTransient(error)).toBe(transient);
      const jwt = fake.calls[0]!.authorization!.replace(/^bearer /, "");
      const logged = warn.mock.calls.flat().join(" ");
      for (const secret of [jwt, testKeys().pkcs1.split("\n")[1]!, "ghs_"]) {
        expect(error?.message).not.toContain(secret);
        expect(logged).not.toContain(secret);
      }
    }
    const fake = fakeApp({ mintStatus: 503 });
    const app = appWith(fake);
    await app.token({ org: "acme", repo: "app", permissions: READ }).catch(() => undefined);
    await app.token({ org: "acme", repo: "app", permissions: READ }).catch(() => undefined);
    expect(fake.mints()).toHaveLength(2);
  });

  test("a bad key fails before any request", async () => {
    const fake = fakeApp();
    const error = await appWith(fake, "nope")
      .token({ org: "acme", repo: "app", permissions: READ })
      .then(
        () => undefined,
        (e: unknown) => e as Error,
      );
    expect(error?.message).toContain("GITHUB_APP_PRIVATE_KEY");
    expect(fake.calls).toEqual([]);
  });
});
