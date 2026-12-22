import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { Fetch } from "@/core/fetch.ts";
import type { RepositoryIdReader } from "@/core/scm/repository.ts";
import { readRepositoryId } from "@/github/repository-id.ts";
import { repositoryNoter } from "@/hosted/note-repository.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";

afterEach(() => mock.restore());

const answer = (more: object = {}) => Response.json({ id: 7, full_name: "acme/app", ...more });

describe("reading a repository's ID (#250)", () => {
  test("asks as the person, once, and gives up after a timeout", async () => {
    const signal = new AbortController().signal;
    const timeout = spyOn(AbortSignal, "timeout").mockReturnValue(signal);
    const sent: [string, RequestInit | undefined][] = [];
    const fetcher: Fetch = async (input, init) => (sent.push([String(input), init]), answer());
    await readRepositoryId("Acme/App#7", "gho_x", fetcher);
    expect(sent).toHaveLength(1);
    expect(sent[0]![0]).toBe("https://api.github.com/repos/acme/app");
    expect(new Headers(sent[0]![1]?.headers).get("authorization")).toBe("bearer gho_x");
    expect(sent[0]![1]?.signal).toBe(signal);
    expect(timeout).toHaveBeenCalledWith(5_000);
  });

  test("a name that would change the path is not asked for", async () => {
    let calls = 0;
    const fetcher: Fetch = async () => (calls++, answer());
    for (const task of ["acme/.#7", "acme/..#7", "nonsense"]) {
      expect(await readRepositoryId(task, "t", fetcher)).toMatchObject({ ok: false });
    }
    expect(calls).toBe(0);
  });

  test.each([undefined, null, 5, "1", "yesterday", "2020-99-99T00:00:00Z"])(
    "a creation time of %p is null and does not block the read",
    async (created) => {
      const read = await readRepositoryId("acme/app#7", "t", async () => answer({ created_at: created }));
      expect(read).toMatchObject({ ok: true, providerCreatedAt: null });
    },
  );
});

const read: RepositoryIdReader = async () => ({ ok: true, id: "7", name: "acme/app", providerCreatedAt: null });

/** note records one run through `presence` and returns what was logged. */
async function note(presence: PresenceStub): Promise<unknown[]> {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  await repositoryNoter("acme", read, presence, 5)({ id: "ws_1", task: "acme/app#7" });
  return warn.mock.calls.flat();
}

describe("writing to the registry (#250)", () => {
  test("names the org it is for", async () => {
    const orgs: (string | null)[] = [];
    const logged = await note({ fetch: async (r) => (orgs.push(r.headers.get(ORG_HEADER)), Response.json({})) });
    expect(orgs).toEqual(["acme"]);
    expect(logged).toEqual([]);
  });

  test.each<[string, PresenceStub["fetch"], string]>([
    ["refuses", async () => new Response(null, { status: 400 }), "the registry gave HTTP 400"],
    ["throws", () => Promise.reject(new Error("acme/app")), "the registry did not answer"],
    ["hangs", () => new Promise<Response>(() => {}), "no answer in time"],
  ])("goes on when the registry %s", async (_, fetch, why) => {
    expect(await note({ fetch })).toEqual([`repository not recorded: ${why}`]);
  });

  test("a slow read and a slow registry share one limit", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const slowly = <T>(value: T) => new Promise<T>((done) => setTimeout(() => done(value), 60));
    const presence = { fetch: () => slowly(Response.json({})) };
    await repositoryNoter(
      "acme",
      async (task) => slowly(await read(task)),
      presence,
      100,
    )({ id: "ws_1", task: "a/b#1" });
    expect(warn.mock.calls.flat()).toEqual(["repository not recorded: no answer in time"]);
  });

  test("a read that ends after the limit writes nothing", async () => {
    spyOn(console, "warn").mockImplementation(() => {});
    let sent = 0;
    let answered: Promise<unknown> = Promise.resolve();
    const slow: RepositoryIdReader = (task) => {
      const late = new Promise((done) => setTimeout(done, 20)).then(() => read(task));
      answered = late;
      return late;
    };
    const presence = { fetch: async () => (sent++, Response.json({})) };
    await repositoryNoter("acme", slow, presence, 5)({ id: "ws_1", task: "a/b#1" });
    await answered;
    expect(sent).toBe(0);
  });

  test("the sighting is timed from before the read", async () => {
    let time = 100;
    spyOn(Date, "now").mockImplementation(() => time);
    const taking: RepositoryIdReader = async (task) => ((time = 200), read(task));
    const sent: unknown[] = [];
    const presence = { fetch: async (r: Request) => (sent.push(await r.json()), Response.json({})) };
    await repositoryNoter("acme", taking, presence)({ id: "ws_1", task: "a/b#1" });
    expect(sent).toMatchObject([{ readAt: 100 }]);
  });
});
