import { githubRepoReader } from "@/github/repo-reader.ts";
import { expect, test } from "bun:test";
import { runActions } from "@/hosted/run-actions.ts";
import type { PresenceStub } from "@/worker/route.ts";

/** world is a presence stub that answers one run, a profile, and the recapture POST, and a GitHub that names a role. */
function world(role: "admin" | "member", recapture = 200, run: object = { userId: 7 }) {
  const posted: string[] = [];
  const presence = {
    fetch: async (request: Request) => {
      const { pathname } = new URL(request.url);
      if (pathname.includes("/recapture")) {
        posted.push(pathname);
        return Response.json({ error: "only a run whose evidence failed can be recaptured" }, { status: recapture });
      }
      if (pathname.startsWith("/internal/profile/")) return Response.json({ id: "prof_1" });
      return Response.json({ id: "ws_1", pilot: "Ada", ...run });
    },
  } as unknown as PresenceStub;
  const fetch = (async () => Response.json({ role, state: "active" })) as unknown as typeof globalThis.fetch;
  const actions = (login: string, userId: number | null = 7) =>
    runActions({
      org: "acme",
      presence,
      fetch,
      read: githubRepoReader({ fetch }),
      session: { login, userId: userId ?? undefined, accessToken: "t" },
    });
  return { actions, posted };
}

test("the run's pilot may request a recapture, whatever their org role", async () => {
  const w = world("member");
  await w.actions("ada").recapture("ws_1");
  expect(w.posted).toHaveLength(1);
});

test("an org owner may, and a stranger may not", async () => {
  const owner = world("admin");
  await owner.actions("grace").recapture("ws_1");
  expect(owner.posted).toHaveLength(1);
  const stranger = world("member");
  await expect(stranger.actions("grace", 8).recapture("ws_1")).rejects.toMatchObject({ status: 403 });
  expect(stranger.posted).toHaveLength(0);
});

test("a session with no user ID is refused before anything is read", async () => {
  const w = world("admin");
  await expect(w.actions("ada", null).recapture("ws_1")).rejects.toMatchObject({ status: 403 });
});

test("only a 409 from the object is a refusal; a server failure is not", async () => {
  await expect(world("admin", 409).actions("ada").recapture("ws_1")).rejects.toMatchObject({ status: 409 });
  const failure = world("admin", 500).actions("ada").recapture("ws_1");
  await expect(failure).rejects.toThrow("HTTP 500");
});

test("the pilot is the account that started the run, whatever its login is now (#250)", async () => {
  const renamed = world("member");
  await renamed.actions("ada-lovelace", 7).recapture("ws_1");
  expect(renamed.posted).toHaveLength(1);
  const retaken = world("member");
  await expect(retaken.actions("ada", 8).recapture("ws_1")).rejects.toMatchObject({ status: 403 });
  expect(retaken.posted).toHaveLength(0);
});

test("a run with no numeric account is recaptured by an org owner only (#250)", async () => {
  const member = world("member", 200, {});
  await expect(member.actions("ada").recapture("ws_1")).rejects.toMatchObject({ status: 403 });
  expect(member.posted).toHaveLength(0);
  const owner = world("admin", 200, {});
  await owner.actions("ada").recapture("ws_1");
  expect(owner.posted).toHaveLength(1);
});
