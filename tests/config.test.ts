import { describe, expect, test } from "bun:test";
import { ConfigError, parseConfig } from "@/config/parse.ts";
import { emptyBoard, handle } from "@/web/server.ts";

describe("parseConfig", () => {
  test("fills defaults", () => {
    const config = parseConfig({ org: "acme", sources: [{ search: "is:open" }], server: "https://p.example/" });
    expect(config).toEqual({
      waivers: { minimumRole: "write", ownRuns: true },
      org: "acme",
      sources: [{ search: "is:open", limit: 200 }],
      server: "https://p.example",
      fields: { status: "Status", priority: "Priority" },
    });
  });
  test("reads a project source", () => {
    const config = parseConfig({ org: "acme", sources: [{ project: 3, status: ["Todo"], limit: 50 }] });
    expect(config.sources).toEqual([{ project: 3, status: ["Todo"], limit: 50 }]);
    const banded = parseConfig({ org: "acme", sources: [{ project: 3, first: ["P0", "P1"] }] });
    expect(banded.sources[0]).toMatchObject({ first: ["P0", "P1"] });
    expect(() => parseConfig({ org: "acme", sources: [{ project: 3, first: "P0" }] })).toThrow("first must be a list");
  });
  test.each([
    [null, "must be a map"],
    [{ sources: [{ search: "x" }] }, "org is required"],
    [{ org: "a", sources: [] }, "at least one source"],
    [{ org: "a", sources: [{ nope: 1 }] }, "needs search"],
    [{ org: "a", sources: [{ search: "x", limit: 0 }] }, "limit"],
    [{ org: "a", sources: [{ search: "x" }], server: "ftp://x" }, "server must be a URL"],
  ])("rejects %p", (document, message) => {
    expect(() => parseConfig(document)).toThrow(ConfigError);
    expect(() => parseConfig(document)).toThrow(message);
  });
});

describe("web", () => {
  test("serves the page and the board", async () => {
    const board = { board: async () => emptyBoard() };
    expect((await handle(new Request("http://x/"), board)).headers.get("content-type")).toContain("text/html");
    const json = await (await handle(new Request("http://x/api/board"), board)).json();
    expect(Array.isArray(json)).toBe(true);
    expect((await handle(new Request("http://x/api/board", { method: "POST" }), board)).status).toBe(405);
    expect((await handle(new Request("http://x/nope"), board)).status).toBe(404);
  });
  test("serves the shared tokens from wboard itself", async () => {
    const response = await handle(new Request("http://x/tokens.css"), { board: async () => emptyBoard() });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/css");
    const css = await response.text();
    expect(css).toContain("Wazoo Design Tokens v1.3.0");
    expect(css).toContain('[data-wz-density="compact"]');
    const page = await (await handle(new Request("http://x/"), { board: async () => emptyBoard() })).text();
    expect(page).toContain('href="tokens.css"');
    // wboard web has no login, so Feedback sends only the page's path.
    expect(page).toContain('name="wboard-login" content=""');
    expect(page).not.toMatch(/https?:\/\/[^"]*wazoo\.dev/);
  });
  test("serves the wazoo.dev favicon from wboard itself, and the page links it", async () => {
    const response = await handle(new Request("http://x/favicon.svg"), { board: async () => emptyBoard() });
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    expect(await response.text()).toContain("<svg");
    const page = await (await handle(new Request("http://x/"), { board: async () => emptyBoard() })).text();
    expect(page).toContain('<link rel="icon" type="image/svg+xml" href="favicon.svg" />');
  });
  test("reports a failed fetch as 502", async () => {
    const response = await handle(new Request("http://x/api/board"), {
      board: async () => Promise.reject(new Error("down")),
    });
    expect(response.status).toBe(502);
  });
  test("streams JSON lines to a page that accepts them, and one line without a stream", async () => {
    const accept = { headers: { accept: "application/x-ndjson" } };
    const views = [
      { columns: emptyBoard(), readAt: 1, done: false },
      { columns: emptyBoard(), readAt: 1, done: true },
    ];
    const streamed = await handle(new Request("http://x/api/board", accept), {
      board: async () => [],
      stream: async (emit) => views.forEach(emit),
    });
    expect(streamed.headers.get("content-type")).toBe("application/x-ndjson");
    expect(
      (await streamed.text())
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).done),
    ).toEqual([false, true]);
    const single = await handle(new Request("http://x/api/board", accept), { board: async () => emptyBoard() });
    expect((await single.text()).trim().split("\n")).toHaveLength(1);
    const failed = await handle(new Request("http://x/api/board", accept), {
      board: async () => Promise.reject(new Error("down")),
    });
    expect(await failed.text()).toBe('{"error":"down"}\n');
  });
});
