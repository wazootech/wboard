import { expect, test } from "bun:test";
import { resolve } from "node:path";

const { waitListed, DEFAULTS } = (await import(resolve("scripts/wait_listed.ts"))) as {
  waitListed: (name: string, version: string, wait: object) => Promise<boolean>;
  DEFAULTS: { limitMs: number; everyMs: number };
};

/** ask runs the wait against one answer per try, on a clock that only the pauses and `takes` move. */
async function ask(answers: (object | number | Error)[], limitMs = DEFAULTS.limitMs, takes = 0) {
  const seen: Record<string, string>[] = [];
  const pauses: number[] = [];
  let time = 0;
  const fetch = async (_url: string, init: { headers: Record<string, string> }) => {
    seen.push(init.headers);
    time += takes;
    const answer = answers[seen.length - 1] ?? {};
    if (answer instanceof Error) throw answer;
    return typeof answer === "number" ? new Response("", { status: answer }) : Response.json(answer);
  };
  const sleep = async (ms: number) => void (pauses.push(ms), (time += ms));
  const wait = { ...DEFAULTS, limitMs, fetch, sleep, now: () => time, log: () => {} };
  return { listed: await waitListed("p", "1.0.1", wait), seen, pauses, time };
}

test("it waits until the listing has the version, asking past every cache", async () => {
  const old = { versions: { "1.0.0": {} } };
  const got = await ask([old, 404, new Error("reset"), {}, { versions: { "1.0.0": {}, "1.0.1": {} } }]);
  expect(got.listed).toBe(true);
  expect(got.seen).toHaveLength(5);
  expect(got.seen[0]?.["cache-control"]).toBe("no-cache");
  expect(got.pauses).toEqual([30_000, 30_000, 30_000, 30_000]);
});

test("it gives up after 15 minutes, however long each request takes", async () => {
  expect(DEFAULTS.limitMs).toBe(15 * 60_000);
  const quick = await ask([]);
  expect([quick.listed, quick.time, quick.seen.length]).toEqual([false, DEFAULTS.limitMs, 30]);
  const slow = await ask([], DEFAULTS.limitMs, 30_000);
  expect([slow.time, slow.seen.length]).toEqual([DEFAULTS.limitMs, 15]);
});

test("a request that never answers is cut off when the time is up", async () => {
  const fetch = (_url: string, init: { signal: AbortSignal }) =>
    new Promise<Response>((_done, fail) => init.signal.addEventListener("abort", () => fail(init.signal.reason)));
  const wait = { ...DEFAULTS, limitMs: 100, fetch, log: () => {} };
  expect(await waitListed("p", "1.0.1", wait)).toBe(false);
});
