import { expect, test } from "bun:test";
import { parseConfig } from "@/config/parse.ts";
import { handleSettings, type SettingsDeps } from "@/hosted/settings.ts";
import { type HubHost, PresenceHub } from "@/worker/hub.ts";
import { CONNECTED_PATH, handleConnected, markConnected } from "@/worker/connected.ts";
import { memoryKv } from "./fixtures/memory-kv.ts";

const H = "https://board.test";

/** host is a hub host that remembers first check-ins in the same storage the connected route reads. */
function host(storage = memoryKv(), now = () => 5): HubHost & { storage: typeof storage } {
  return {
    storage,
    sockets: () => [],
    accept: () => {
      throw new Error("no sockets");
    },
    load: () => [],
    save: () => {},
    wakeAt: () => {},
    checkedIn: (login) => markConnected(storage, login, now()),
  };
}

const deps = (storage: ReturnType<typeof memoryKv>, login = "Ada"): SettingsDeps => ({
  config: async () => parseConfig({ org: "acme", sources: [{ search: "org:acme" }] }),
  csrf: "t0k",
  login,
  checkIns: { org: "acme", presence: { fetch: async (request) => handleConnected(request, storage) } },
});

const connect = async (settings: SettingsDeps) => {
  const response = await handleSettings(new Request(`${H}/acme/api/connect`), "/api/connect", settings);
  return (await response!.json()) as { line: string; connected: boolean };
};

test("the Connect panel gives the tier-2 line, and flips to connected after the first session checks in", async () => {
  const storage = memoryKv();
  const hub = new PresenceHub(host(storage), async (token) => token);
  const settings = deps(storage);

  expect(await connect(settings)).toEqual({
    line: "claude mcp add --scope user --transport http wboard https://board.test/acme/mcp",
    connected: false,
  });

  // Someone else checking in does not connect Ada.
  const claim = (login: string, task: number) =>
    hub.fetch(
      new Request(`https://presence.test/v1/presence/acme/app/${task}`, {
        method: "PUT",
        headers: { authorization: `bearer ${login}` },
        body: JSON.stringify({ session: `s-${login}`, harness: "claude-code" }),
      }),
    );
  expect((await claim("bob", 1)).status).toBe(200);
  expect((await connect(settings)).connected).toBe(false);

  // A refused claim (the task is held) does not connect the loser.
  expect((await claim("ada", 1)).status).toBe(409);
  expect((await connect(settings)).connected).toBe(false);

  expect((await claim("ada", 2)).status).toBe(200);
  expect((await connect(settings)).connected).toBe(true);
  expect(storage.get("connected:ada")).toBe(5);
});

test("the first check-in time is kept, and the route rejects odd logins and methods", async () => {
  const storage = memoryKv();
  markConnected(storage, "Ada", 1);
  markConnected(storage, "ada", 2);
  expect(storage.get("connected:ada")).toBe(1);
  markConnected(storage, "../x", 3);
  expect([...storage.map.keys()]).toEqual(["connected:ada"]);
  const at = (path: string, method = "GET") =>
    handleConnected(new Request(`https://presence.internal${CONNECTED_PATH}${path}`, { method }), storage);
  markConnected(storage, "Mona_Acme", 4);
  expect(await at("mona_acme").json()).toEqual({ at: 4 });
  expect(await at("ada").json()).toEqual({ at: 1 });
  expect((await at("bob")).status).toBe(404);
  expect((await at("a%2Fb")).status).toBe(400);
  expect((await at("ada", "PUT")).status).toBe(405);
});

test("an Enterprise Managed User login with an underscore connects", async () => {
  const storage = memoryKv();
  const hub = new PresenceHub(host(storage), async (token) => token);
  const settings = deps(storage, "Mona_Acme");
  expect((await connect(settings)).connected).toBe(false);
  const claim = new Request("https://presence.test/v1/presence/acme/app/1", {
    method: "PUT",
    headers: { authorization: "bearer mona_acme" },
    body: JSON.stringify({ session: "s1", harness: "claude-code" }),
  });
  expect((await hub.fetch(claim)).status).toBe(200);
  expect((await connect(settings)).connected).toBe(true);
  expect(storage.get("connected:mona_acme")).toBe(5);
});

test("a failed connected check still gives the line, and the panel refuses without a presence stub or a POST", async () => {
  const broken = {
    ...deps(memoryKv()),
    checkIns: { org: "acme", presence: { fetch: async () => new Response(null, { status: 500 }) } },
  };
  expect(await connect(broken)).toEqual({
    line: "claude mcp add --scope user --transport http wboard https://board.test/acme/mcp",
    connected: false,
  });
  const throwing = {
    ...broken,
    checkIns: { org: "acme", presence: { fetch: async () => Promise.reject(new Error("down")) } },
  };
  expect((await connect(throwing)).connected).toBe(false);
  const { checkIns: _none, ...bare } = deps(memoryKv());
  const get = await handleSettings(new Request(`${H}/acme/api/connect`), "/api/connect", bare);
  expect(get!.status).toBe(409);
  const post = await handleSettings(
    new Request(`${H}/acme/api/connect`, { method: "POST" }),
    "/api/connect",
    deps(memoryKv()),
  );
  expect(post).toBeUndefined();
});
