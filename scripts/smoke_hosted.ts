/**
 * smoke_hosted.ts drives the hosted dashboard through the Worker in Miniflare: GitHub sign-in against a fake GitHub,
 * the board and host APIs with the session cookie, and a live change pushed from the PresenceObject.
 */

import { parseConfig } from "@/config/parse.ts";
import { createPresenceClient } from "@/presence/client.ts";
import { withSources } from "@/presence/sources.ts";
import { smokeDeploy } from "./smoke_deploy.ts";

/** HOSTED_BINDINGS are throwaway Worker secrets for the smoke run. */
export const HOSTED_BINDINGS = {
  GITHUB_CLIENT_ID: "Iv1.smoke",
  GITHUB_CLIENT_SECRET: "smoke",
  SESSION_SECRET: "ab".repeat(32),
};

/** fakeOAuth answers GitHub's token endpoint, the org's wboard.yml, and an empty GraphQL search, or returns undefined. */
export function fakeOAuth(url: URL): Response | undefined {
  if (url.hostname === "github.com" && url.pathname === "/login/oauth/access_token") {
    return Response.json({ access_token: "t-ada", refresh_token: "r-ada", expires_in: 28_800 });
  }
  if (url.pathname === "/repos/acme/.github/contents/wboard.yml")
    return new Response("sources:\n  - search: org:acme\n");
  if (url.pathname === "/user/memberships/orgs/acme") return Response.json({ role: "admin", state: "active" });
  if (url.pathname === "/repos/acme/app")
    return Response.json({ id: 1, full_name: "acme/app", created_at: "2020-01-01T00:00:00Z" });
  if (url.pathname === "/graphql") return Response.json({ data: { search: { nodes: [], pageInfo: {} } } });
  return undefined;
}

const cookieOf = (response: Response, name: string) =>
  response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith(`${name}=`))
    ?.split(";")[0] ?? "";

function expect(ok: boolean, what: string): void {
  if (!ok) throw new Error(`hosted: ${what}`);
}

/** signIn signs ada in and returns the session cookie. */
export async function signIn(base: string): Promise<string> {
  const login = await fetch(`${base}/auth/login?org=acme`, { redirect: "manual" });
  const state = new URL(login.headers.get("location") ?? "").searchParams.get("state");
  const headers = { cookie: cookieOf(login, "wboard_oauth") };
  const back = await fetch(`${base}/auth/callback?code=c&state=${state}`, { headers, redirect: "manual" });
  expect(back.headers.get("location") === "/acme/", `callback redirected to ${back.headers.get("location")}`);
  return cookieOf(back, "wboard_session");
}

/** waitForChange reads the event stream until a change event arrives. */
async function waitForChange(body: ReadableStream<Uint8Array>, trigger: () => Promise<unknown>): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let triggered = false;
  while (!text.includes("event: change")) {
    const { value, done } = await reader.read();
    if (done) throw new Error("hosted: event stream ended");
    text += decoder.decode(value);
    if (!triggered && text.includes("retry:")) {
      triggered = true;
      await trigger();
    }
  }
  await reader.cancel();
}

/** driveHosted signs in and uses the hosted dashboard at `base`, the Worker's root URL without a trailing slash. */
export async function driveHosted(base: string, within: <T>(promise: Promise<T>, what: string) => Promise<T>) {
  const root = await fetch(`${base}/`, { redirect: "manual" });
  expect(root.headers.get("location") === "/acme/", "/ does not redirect to the only org");
  expect((await fetch(`${base}/acme/api/board`)).status === 401, "the board API answered without a session");
  const cookie = await signIn(base);
  const get = (path: string) => fetch(`${base}/acme${path}`, { headers: { cookie } });
  const page = await get("/");
  expect(page.status === 200 && (await page.text()).includes('content="/auth/logout"'), "no dashboard page");
  const settings = await get("/settings");
  expect(settings.status === 200 && (await settings.text()).includes("Sign in again"), "no settings page");
  expect(Array.isArray(await (await get("/api/board")).json()), "the board is not a list");
  expect(Array.isArray(await (await get("/api/board")).json()), "the cached board is not a list");
  expect(Array.isArray(await (await get("/api/runners")).json()), "runners are not a list");
  const backends = (await (await get("/api/bindings")).json()) as { person?: { bindings?: unknown } };
  expect(Array.isArray(backends.person?.bindings), "no backend bindings through the Durable Object");
  const events = await get("/api/events");
  expect(events.ok && events.body !== null, "no event stream");
  const ada = createPresenceClient(`${base}/acme`, "t-ada");
  const claim = () => ada.put({ task: "acme/app#9", session: "s9", harness: "codex", activity: "claimed" });
  await within(waitForChange(events.body!, claim), "a live change on the hosted event stream");
  await ada.release("acme/app#9");
  const local = parseConfig({ org: "acme", server: `${base}/acme` }, { serverSources: true });
  expect((await withSources(local, "t-ada")).sources.length === 1, "no sources for a wboard.yml that names none");
  expect((await fetch(`${base}/acme/v1/sources`)).status === 401, "sources were given out without a token");
  expect(await smokeDeploy({ base, org: "acme", task: "acme/app#10" }, "t-ada"), "the deploy smoke script failed");
}
