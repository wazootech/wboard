import { describe, expect, test } from "bun:test";
import { serveSessionApi } from "@/hosted/session-api.ts";
import { issueSessionToken, sessionTokenKey } from "@/worker/session-token.ts";
import { routeToOrg } from "@/worker/route.ts";
import { waiverKey, verifiedWaiver, MAX_WAIVER_MS } from "@/core/seal/waiver.ts";
import { BOARD, CSRF, echo, failedScope, waiverWorld, type Options } from "./fixtures/waiver-world.ts";
import { session } from "./fixtures/run-world.ts";
import { seal, scope } from "./fixtures/seal-fixtures.ts";

const yml = (waivers: string) => `sources:\n  - project: 1\nwaivers:\n${waivers}`;
const BASE: Record<string, string> = { maintain: "write", triage: "read" };
const role = (name: string, permission = BASE[name] ?? name) => ({ permission, role_name: name });

/** refused checks that both routes answer `status` and that nothing was recorded. */
async function refused(w: Awaited<ReturnType<typeof waiverWorld>>, status: number, says?: string) {
  for (const verb of ["settlement-waiver", "waive-settlement"]) {
    const got = await w.send(verb);
    expect(got.status).toBe(status);
    if (says) expect(got.body.error).toContain(says);
  }
  expect(w.rows()).toEqual([]);
  expect(w.events()).toEqual([]);
}

describe("signing a waiver", () => {
  test("previews what will be signed, then records a signed waiver that names the person", async () => {
    const w = await waiverWorld();
    const terms = await w.send("settlement-waiver");
    expect(terms).toMatchObject({ status: 200, body: { sealId: "seal_1", headSha: w.gh.head, ownRun: true } });
    expect(terms.body.unsettled).toEqual([{ repository: "acme/app", failure: "diff_incomplete" }]);
    expect(terms.body.patchIdentity).toBe(await w.gateIdentity());
    const done = await w.send("waive-settlement");
    expect(done).toMatchObject({ status: 200, body: { waived: true, ownRun: true } });
    const row = w.rows()[0]!;
    const profile = w.kv.get("github-profile:42");
    expect(row).toMatchObject({ waivedBy: profile, scopes: ["acme/app"], patchIdentity: terms.body.patchIdentity });
    expect(row.expiresAt - row.signedAt).toBe(MAX_WAIVER_MS);
    expect(done.body.waiverId).toBe(row.id);
    expect(verifiedWaiver(waiverKey("ef".repeat(32)), row)).toBe(true);
    const [event] = w.events();
    expect(JSON.stringify(event)).toContain(String(profile));
    expect(String(event?.detail ?? JSON.stringify(event))).toContain("own_run");
    expect(JSON.stringify(done.body)).not.toContain("gh-ada");
  });

  test("the identity, scopes and signer in a request body are ignored", async () => {
    const w = await waiverWorld();
    const forged = {
      ...echo((await w.send("settlement-waiver")).body),
      headSha: "f".repeat(40),
      scopes: ["acme/other"],
      waivedBy: "prof_00000000-0000-4000-8000-000000000009",
      userId: 9,
      whySalt: "0".repeat(32),
      expiresAt: 9e15,
    };
    expect((await w.send("waive-settlement", { body: forged })).status).toBe(200);
    const row = w.rows()[0]!;
    expect(row).toMatchObject({ scopes: ["acme/app"], sealId: "seal_1", waivedBy: w.kv.get("github-profile:42") });
    expect(row.patchIdentity).toBe(await w.gateIdentity());
    expect(row.expiresAt - row.signedAt).toBe(MAX_WAIVER_MS);
  });

  test("a head that moves after the preview refuses the signature until it is previewed again", async () => {
    const w = await waiverWorld();
    const shown = (await w.send("settlement-waiver")).body;
    w.gh.head = "d".repeat(40);
    w.gh.line = "two";
    const stale = await w.send("waive-settlement", { body: echo(shown) });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toContain("the patch changed");
    expect(w.rows()).toEqual([]);
    expect((await w.send("waive-settlement")).status).toBe(200);
    expect(w.rows()[0]!.headSha).toBe(w.gh.head);
    expect(w.rows()[0]!.patchIdentity).not.toBe(shown.patchIdentity);
    const gone = await waiverWorld();
    const before = (await gone.send("settlement-waiver")).body;
    gone.gh.pullState = "closed";
    expect((await gone.send("waive-settlement", { body: echo(before) })).status).toBe(422);
    expect(gone.rows()).toEqual([]);
  });

  test("a POST that does not repeat what was shown is a 409", async () => {
    const w = await waiverWorld();
    const good = echo((await w.send("settlement-waiver")).body);
    for (const [key, wrong, says] of [
      ["patchIdentity", "wbdiff-v1:sha256:ff", "patch changed"],
      ["sealId", "seal_9", "seal changed"],
      ["sealId", null, "seal changed"],
      ["unsettled", ["acme/other"], "repositories changed"],
      ["unsettled", [], "repositories changed"],
      ["unsettled", [{ toString: null }], "from the preview"],
      ["unsettled", ["acme/app", 1], "from the preview"],
      ["patchIdentity", undefined, "from the preview"],
      ["sealId", undefined, "from the preview"],
      ["unsettled", undefined, "from the preview"],
      ["withdrawn", undefined, "from the preview"],
    ] as const) {
      const got = await w.send("waive-settlement", { body: { ...good, [key]: wrong } });
      expect(got.status).toBe(409);
      expect(got.body.error).toContain(says);
    }
    expect(w.rows()).toEqual([]);
  });

  test("a bad reason is a 400", async () => {
    const w = await waiverWorld();
    for (const body of [{ reasonCategory: "x", why: "y" }, { reasonCategory: "other", why: " " }, null])
      expect((await w.send("waive-settlement", { body: body ?? "junk" })).status).toBe(400);
    const long = { reasonCategory: "other", why: "x".repeat(201) };
    expect((await w.send("waive-settlement", { body: long })).status).toBe(400);
    expect(w.rows()).toEqual([]);
  });
});

describe("who may call", () => {
  test("no session, no CSRF token, and a foreign origin are refused", async () => {
    const w = await waiverWorld();
    for (const headers of [{ cookie: "" }, { "x-wboard-token": "wrong" }] as Record<string, string>[]) {
      for (const verb of ["settlement-waiver", "waive-settlement"])
        expect([401, 403]).toContain((await w.send(verb, { headers })).status);
    }
    const foreign = await w.send("waive-settlement", { headers: { origin: "https://evil.test" } });
    expect(foreign.status).toBe(403);
    expect(w.rows()).toEqual([]);
  });

  test("a session token never reaches the routes", async () => {
    const key = (await sessionTokenKey("ef".repeat(32)))!;
    const { token } = await issueSessionToken(key, "acme", session({ state: "running" }));
    let forwarded = 0;
    const presence = () => ({ fetch: async () => (forwarded++, new Response("{}")) });
    for (const verb of ["settlement-waiver", "waive-settlement"]) {
      const request = new Request(`${BOARD}/acme/api/runs/ws_1/${verb}`, {
        method: "POST",
        headers: { authorization: `bearer ${token}`, origin: BOARD, "x-wboard-token": CSRF },
        body: "{}",
      });
      const app = { sessionKey: key } as never;
      const hosted = {
        asSession: (org: string, r: Request, path: string) =>
          serveSessionApi(org, r, path, { app, presence, now: Date.now }),
        dashboard: () => Promise.reject(new Error("a token reached the dashboard")),
      } as never;
      const response = await routeToOrg(request, new Set(["acme"]), async () => new Response(), hosted);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "a session token reaches only the message API" });
    }
    expect(forwarded).toBe(0);
  });

  test("a session with no account, and a person with no profile, are refused", async () => {
    const w = await waiverWorld();
    const headers = { cookie: await w.cookie(null) };
    const asked = { reasonCategory: "other", why: "because" };
    for (const got of [
      await w.send("settlement-waiver", { headers }),
      await w.send("waive-settlement", { headers, body: asked }),
    ]) {
      expect(got.status).toBe(403);
      expect(got.body.error).toContain("sign out and in again");
    }
    expect(w.rows()).toEqual([]);
    await refused(await waiverWorld({ profile: false }), 403, "profile");
  });

  test("a role below write, an error, or no permission is refused", async () => {
    for (const permission of [role("read"), role("triage", "read"), role("", "none"), role("auditor", "read")]) {
      const w = await waiverWorld();
      w.gh.permission = permission;
      await refused(w, 403, "write");
    }
    const down = await waiverWorld();
    down.gh.permission = role("admin");
    down.gh.permissionStatus = 500;
    await refused(down, 403);
  });

  test("a custom role counts as the permission it grants", async () => {
    const w = await waiverWorld();
    w.gh.permission = role("release-captain", "write");
    expect((await w.send("waive-settlement")).status).toBe(200);
  });

  test("permission lost after the preview refuses the signature", async () => {
    const w = await waiverWorld();
    const shown = await w.send("settlement-waiver");
    w.gh.permission = role("read");
    expect((await w.send("waive-settlement", { body: echo(shown.body) })).status).toBe(403);
    expect(w.rows()).toEqual([]);
  });
});

describe("the org's settings", () => {
  for (const [minimum, below, at] of [
    ["write", "triage", "write"],
    ["maintain", "write", "maintain"],
    ["admin", "maintain", "admin"],
  ] as const) {
    test(`minimumRole ${minimum} refuses ${below} and accepts ${at}`, async () => {
      const w = await waiverWorld();
      w.gh.yml = yml(`  minimumRole: ${minimum}\n`);
      w.gh.permission = role(below);
      await refused(w, 403, minimum);
      w.gh.permission = role(at);
      expect((await w.send("waive-settlement")).status).toBe(200);
    });
  }

  test("minimumRole owner needs an org owner who is an admin of the repository", async () => {
    const w = await waiverWorld();
    w.gh.yml = yml("  minimumRole: owner\n");
    w.gh.permission = role("admin");
    await refused(w, 403, "owner");
    w.gh.orgRole = "admin";
    w.gh.permission = role("maintain");
    await refused(w, 403, "owner");
    w.gh.permission = role("admin");
    expect((await w.send("waive-settlement")).status).toBe(200);
  });

  test("ownRuns false refuses the person who started the run, and not someone else", async () => {
    const own = await waiverWorld();
    own.gh.yml = yml("  ownRuns: false\n");
    await refused(own, 403, "ownRuns");
    const other = await waiverWorld({ run: { userId: 7, pilot: "grace" } });
    other.gh.yml = yml("  ownRuns: false\n");
    expect(await other.send("waive-settlement")).toMatchObject({ status: 200, body: { ownRun: false } });
    expect(JSON.stringify(other.events())).not.toContain("own_run");
  });

  test("an invalid value refuses and names the key", async () => {
    for (const [line, key] of [
      ["  minimumRole: read\n", "waivers.minimumRole"],
      ["  ownRuns: maybe\n", "waivers.ownRuns"],
      ["  ownRun: false\n", "waivers.ownRun"],
    ]) {
      const w = await waiverWorld();
      w.gh.yml = yml(line!);
      await refused(w, 403, key);
    }
  });

  test("settings are read again at signing, uncached, from the default branch", async () => {
    const w = await waiverWorld();
    const shown = await w.send("settlement-waiver");
    w.gh.yml = yml("  minimumRole: admin\n");
    expect((await w.send("waive-settlement", { body: echo(shown.body) })).status).toBe(403);
    const reads = w.gh.urls.filter((u) => u.includes("wboard.yml"));
    expect(reads).toEqual(Array(2).fill("/repos/acme/.github/contents/wboard.yml"));
  });
});

describe("what there is to waive", () => {
  const settled = (runId: string) => [seal({ runId, scopes: [scope({ repository: "acme/app" })] })];

  test("settled evidence, a reviewer, and a live run are a 409", async () => {
    const cases: Options[] = [
      { seals: settled },
      { run: { review: { pullRequest: "https://github.com/acme/app/pull/5", round: 1, writer: "ws_0" } } },
      { run: { endedAt: undefined, state: "running" } },
    ];
    for (const options of cases) await refused(await waiverWorld(options), 409, "nothing to waive");
  });

  test("a run from before seals gets a waiver with no seal", async () => {
    const w = await waiverWorld({ predates: true });
    expect((await w.send("waive-settlement")).status).toBe(200);
    expect(w.rows()[0]).toMatchObject({ sealId: null, scopes: ["acme/app"] });
  });

  test("two unsettled repositories are both named, and both need permission", async () => {
    const two = (runId: string) => [seal({ runId, scopes: [failedScope(), failedScope("acme/lib")] })];
    const w = await waiverWorld({ seals: two });
    const shown = await w.send("settlement-waiver");
    w.gh.urls.length = 0;
    expect((await w.send("waive-settlement", { body: echo(shown.body) })).status).toBe(200);
    expect(w.rows()[0]!.scopes).toEqual(["acme/app", "acme/lib"]);
    expect(w.gh.urls.filter((u) => u.endsWith("/permission")).length).toBe(2);
  });

  test("a failed recapture beside a settled seal at the live head leaves nothing to waive", async () => {
    const both = (runId: string) => [
      seal({ runId, scopes: [scope({ repository: "acme/app", endRef: "a".repeat(40) })] }),
      seal({ id: "seal_2", contentHash: "y", runId, capturedAt: Date.now() + 1000, scopes: [failedScope()] }),
    ];
    await refused(await waiverWorld({ seals: both }), 409, "every repository is settled");
  });

  test("a run that reported no pull request has no live identity", async () => {
    await refused(await waiverWorld({ run: { done: undefined } }), 422, "identity");
  });
});

describe("runs that can have no waiver", () => {
  test("a legacy run and a run with no delegation are a 409", async () => {
    for (const run of [{ legacy: true }, { delegation: undefined }]) {
      const w = await waiverWorld();
      w.sql.exec("UPDATE sessions SET detail = ? WHERE id = ?", JSON.stringify({ ...w.record, ...run }), w.record.id);
      await refused(w, 409, "nothing to waive");
    }
  });
});
