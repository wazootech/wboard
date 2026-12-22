import { expect, test } from "bun:test";
import type { RepoId } from "@/core/scm/types.ts";
import { sameTask } from "@/core/task.ts";
import { LEASE_MS, type PresenceRecord } from "@/presence/types.ts";
import { type HubHost, PresenceHub } from "@/worker/hub.ts";

const ONE = "repo_00000000-0000-4000-8000-000000000001" as RepoId;
const TWO = "repo_00000000-0000-4000-8000-000000000002" as RepoId;
const APP = "acme/app#7";
const WEB = "acme/web#7";
const URL_OF = "https://p/v1/presence/acme/app/7";
const AUTH = { authorization: "Bearer gh" };
const REPOS: Record<string, RepoId> = { ws_one: ONE, ws_two: TWO, ws_web: ONE };

function hub() {
  const sent: [string, string | undefined][] = [];
  const ended: [string, string, string | undefined][] = [];
  let saved: PresenceRecord[] = [];
  let now = 1000;
  let wake: number | undefined;
  const say = (text: string) => {
    const event = JSON.parse(text) as { type: string; task?: string; record?: PresenceRecord };
    if (event.type !== "snapshot") sent.push([event.type, event.task ?? event.record?.task]);
  };
  const host = {
    sockets: () => [{ send: say, tag: () => ({ kind: "watch" }) }],
    load: () => saved,
    save: (records: PresenceRecord[]) => (saved = records),
    wakeAt: (time?: number) => (wake = time),
    ended: (task: string, by: string, run?: string) => ended.push([task, by, run]),
    repoOf: (id: string) => REPOS[id],
  } as unknown as HubHost;
  const made = new PresenceHub(
    host,
    async () => "ada",
    () => now,
  );
  const claim = (session: string, task = APP) => {
    const body = JSON.stringify({ session, harness: "claude-code" });
    const url = URL_OF.replace("acme/app", task.split("#")[0]!);
    return made.fetch(new Request(url, { method: "PUT", headers: AUTH, body }));
  };
  const read = () => made.fetch(new Request("https://p/v1/presence", { headers: AUTH }));
  const pass = () => (now += LEASE_MS);
  return { made, sent, ended, claim, read, pass, wake: () => wake, now: () => now, saved: () => saved };
}

test.each(["a read", "a renewal by the sync", "a release by the sync", "a release by name"])(
  "%s after a lapse leaves the ending to the alarm",
  async (how) => {
    const w = hub();
    await w.claim("hand");
    w.pass();
    if (how === "a read") expect(await (await w.read()).json()).toEqual([]);
    if (how === "a renewal by the sync") expect(w.made.renewHeld(APP, "hand")).toBe(false);
    if (how === "a release by the sync") expect(w.made.releaseHeld(APP, "hand")).toBe(false);
    if (how === "a release by name") await w.made.fetch(new Request(URL_OF, { method: "DELETE", headers: AUTH }));
    expect(w.made.held()).toEqual([]);
    w.made.alarm();
    expect(w.ended).toEqual([[APP, "lease-expiry", undefined]]);
  },
);

test("a claim over a lapsed lease wakes the alarm at once, which ends only the old holder", async () => {
  const w = hub();
  await w.claim("old");
  w.pass();
  await w.claim("new");
  expect(w.wake()).toBeLessThanOrEqual(w.now());
  w.made.alarm();
  expect(w.ended).toEqual([[APP, "lease-expiry", "old"]]);
  expect(w.saved().map((r) => r.session)).toEqual(["new"]);
  expect(w.sent.slice(-2)).toEqual([
    ["release", APP],
    ["put", APP],
  ]);
});

test("a late renewal ends nothing", async () => {
  const w = hub();
  await w.claim("hand");
  w.pass();
  await w.claim("hand");
  w.made.alarm();
  expect(w.ended).toEqual([]);
  expect(w.saved()).toHaveLength(1);
});

test("a lapse under a shared name sends watchers the lease that is left", async () => {
  const w = hub();
  await w.claim("ws_one");
  w.pass();
  await w.claim("ws_two");
  w.sent.length = 0;
  w.made.alarm();
  expect(w.sent).toEqual([
    ["release", APP],
    ["put", APP],
  ]);
});

test("a claim that moves to another name releases the old one and ends nothing", async () => {
  const w = hub();
  await w.claim("ws_one");
  w.sent.length = 0;
  await w.claim("ws_one", WEB);
  expect(w.sent).toEqual([
    ["release", APP],
    ["put", WEB],
  ]);
  expect([w.ended, w.made.held().map((r) => r.task)]).toEqual([[], [WEB]]);
});

test("with a repository unknown on either side, only the very name is the same item", () => {
  expect(sameTask(APP, undefined, WEB, ONE)).toBe(false);
  expect(sameTask(APP, ONE, WEB, undefined)).toBe(false);
  expect(sameTask(APP, undefined, APP, ONE)).toBe(true);
});
