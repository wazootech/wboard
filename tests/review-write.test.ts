import { expect, spyOn, test } from "bun:test";
import { internalFor } from "@/worker/internal.ts";
import worker from "@/worker/index.ts";
import { writeTwice } from "@/worker/review-write.ts";
import { freshStub, type PresenceStub } from "@/worker/route.ts";

/** breaking is a namespace whose first stub throws once and then stays broken, as a Durable Object stub may. */
function breaking() {
  const count = { stubs: 0, sent: 0 };
  const getByName = (): PresenceStub => {
    const first = ++count.stubs === 1;
    return {
      fetch: async () => {
        count.sent++;
        if (first) throw new Error("the object reset");
        return Response.json([]);
      },
    };
  };
  return { count, getByName };
}

test("the retry goes to a fresh stub, and the first error is logged (#326)", async () => {
  const namespace = breaking();
  const internal = internalFor("acme", freshStub(namespace, "acme"));
  const warn = spyOn(console, "warn").mockImplementation(() => undefined);
  await writeTwice("ws_1", () => internal.live());
  expect(namespace.count).toEqual({ stubs: 2, sent: 2 });
  expect(warn.mock.calls.flat().join(" ")).toContain("the object reset");
  warn.mockRestore();
});

test("an overloaded object is not asked again, and a second failure is thrown", async () => {
  let sent = 0;
  const busy = Object.assign(new Error("busy"), { overloaded: true });
  await expect(writeTwice("ws_1", async () => Promise.reject((sent++, busy)))).rejects.toThrow("busy");
  expect(sent).toBe(1);
  const warn = spyOn(console, "warn").mockImplementation(() => undefined);
  await expect(writeTwice("ws_1", async () => Promise.reject((sent++, new Error("down"))))).rejects.toThrow("down");
  expect(sent).toBe(3);
  warn.mockRestore();
});

test("the cron makes a stub for each request to an org's object", async () => {
  const count = { stubs: 0, sent: 0 };
  const PRESENCE = {
    getByName: (): PresenceStub => {
      count.stubs++;
      return { fetch: async () => (count.sent++, Response.json([])) };
    },
  };
  const work: Promise<unknown>[] = [];
  const env = { ORGS: "acme", PRESENCE } as unknown as Parameters<typeof worker.scheduled>[1];
  await worker.scheduled(undefined, env, { waitUntil: (p) => void work.push(p) });
  await Promise.all(work);
  expect(count.sent).toBeGreaterThan(1);
  expect(count.stubs).toBe(count.sent);
});
