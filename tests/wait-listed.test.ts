import { expect, test } from "bun:test";
import { resolve } from "node:path";

const { waitListed, DEFAULTS } = (await import(resolve("scripts/wait_listed.ts"))) as {
  waitListed: (name: string, version: string, wait: object) => Promise<boolean>;
  DEFAULTS: { tries: number; everyMs: number };
};

/** ask runs the wait against one answer per try. */
async function ask(...answers: (object | number | Error)[]) {
  const seen: Record<string, string>[] = [];
  const pauses: number[] = [];
  const fetch = async (_url: string, init: { headers: Record<string, string> }) => {
    seen.push(init.headers);
    const answer = answers[seen.length - 1]!;
    if (answer instanceof Error) throw answer;
    return typeof answer === "number" ? new Response("", { status: answer }) : Response.json(answer);
  };
  const sleep = async (ms: number) => void pauses.push(ms);
  const wait = { ...DEFAULTS, tries: answers.length, fetch, sleep, log: () => {} };
  return { listed: await waitListed("p", "1.0.1", wait), seen, pauses };
}

test("it waits until the listing has the version, asking past every cache", async () => {
  const old = { versions: { "1.0.0": {} } };
  const got = await ask(old, 404, new Error("reset"), {}, { versions: { "1.0.0": {}, "1.0.1": {} } });
  expect(got.listed).toBe(true);
  expect(got.seen).toHaveLength(5);
  expect(got.seen[0]?.["cache-control"]).toBe("no-cache");
  expect(got.pauses).toEqual([30_000, 30_000, 30_000, 30_000]);
});

test("it gives up after its last try, and by default asks for 15 minutes", async () => {
  const got = await ask({ versions: {} }, { versions: {} });
  expect(got).toMatchObject({ listed: false, pauses: [30_000] });
  expect((DEFAULTS.tries - 1) * DEFAULTS.everyMs).toBe(15 * 60_000);
});
