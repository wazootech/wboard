import { expect, test } from "bun:test";
import { repoPermission, roleAtLeast } from "@/hosted/repo-permission.ts";
import { parseWaivers } from "@/config/waivers.ts";

const answering = (body: unknown, status = 200) => {
  const calls: { url: string; auth: string | null }[] = [];
  const fetch = async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    calls.push({ url: String(input), auth: new Headers(init?.headers).get("authorization") });
    return Response.json({ user: { id: 42 }, ...(body as object) }, { status });
  };
  return { fetch: fetch as typeof globalThis.fetch, calls };
};

test("asks with the person's own token and reads role_name", async () => {
  const g = answering({ permission: "write", role_name: "maintain" });
  expect(await repoPermission("ada", "o/r", "tok", g.fetch, 42)).toBe("maintain");
  expect(g.calls[0]?.url).toBe("https://api.github.com/repos/o/r/collaborators/ada/permission");
  expect(g.calls[0]?.auth).toContain("tok");
});

test("a custom role counts as its permission value", async () => {
  const g = answering({ permission: "write", role_name: "release-captain" });
  expect(await repoPermission("ada", "o/r", "t", g.fetch, 42)).toBe("write");
});

test("no permission, an error status, a network error, or a bad repo answers false", async () => {
  const none = answering({ permission: "none", role_name: "" });
  expect(await repoPermission("ada", "o/r", "t", none.fetch, 42)).toBe(false);
  for (const status of [403, 404, 500]) {
    const g = answering({ permission: "admin", role_name: "admin" }, status);
    expect(await repoPermission("ada", "o/r", "t", g.fetch, 42)).toBe(false);
  }
  const down = (async () => {
    throw new TypeError("offline");
  }) as unknown as typeof globalThis.fetch;
  expect(await repoPermission("ada", "o/r", "t", down, 42)).toBe(false);
  expect(await repoPermission("ada", "o", "t", answering({ permission: "admin", role_name: "admin" }).fetch, 42)).toBe(
    false,
  );
});

test("an answer that names another account, or none, is refused", async () => {
  const body = { permission: "admin", role_name: "admin" };
  for (const user of [{ id: 43 }, {}, undefined])
    expect(await repoPermission("ada", "o/r", "t", answering({ ...body, user }).fetch, 42)).toBe(false);
  const nameless = answering({ ...body, user: undefined }).fetch;
  expect(await repoPermission("ada", "o/r", "t", nameless, undefined)).toBe(false);
});

test("the role never exceeds what permission allows", async () => {
  for (const [permission, roleName, role] of [
    ["read", "admin", "read"],
    ["read", "write", "read"],
    ["write", "admin", "write"],
    ["write", "maintain", "maintain"],
    ["read", "triage", "triage"],
  ]) {
    const g = answering({ permission, role_name: roleName });
    expect(await repoPermission("ada", "o/r", "t", g.fetch, 42)).toBe(role as never);
  }
  const unsaid = answering({ role_name: "admin" });
  expect(await repoPermission("ada", "o/r", "t", unsaid.fetch, 42)).toBe(false);
});

test("roles rank read < triage < write < maintain < admin", () => {
  expect(roleAtLeast("maintain", "write")).toBe(true);
  expect(roleAtLeast("triage", "write")).toBe(false);
  expect(roleAtLeast(false, "read")).toBe(false);
});

test("waiver settings take defaults and name an invalid key", () => {
  for (const empty of [undefined, null, {}])
    expect(parseWaivers(empty)).toEqual({ minimumRole: "write", ownRuns: true });
  expect(parseWaivers({ minimumRole: "owner", ownRuns: false })).toEqual({ minimumRole: "owner", ownRuns: false });
  expect(parseWaivers({ minimumRole: "read" })).toEqual({ invalid: "waivers.minimumRole" });
  expect(parseWaivers({ minimumRole: null })).toEqual({ invalid: "waivers.minimumRole" });
  expect(parseWaivers({ ownRuns: "false" })).toEqual({ invalid: "waivers.ownRuns" });
  expect(parseWaivers({ minimumrole: "admin" })).toEqual({ invalid: "waivers.minimumrole" });
  expect(parseWaivers("admin")).toEqual({ invalid: "waivers" });
});
