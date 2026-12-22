import { expect, test } from "bun:test";
import { McpHandler, VERSION } from "@/mcp/protocol.ts";

test("MCP reports the package's own version", async () => {
  const pkg = (await Bun.file("package.json").json()) as { version: string };
  const reply = await new McpHandler([], VERSION).handle({ id: 1, method: "initialize" });
  expect(reply).toMatchObject({ result: { serverInfo: { version: pkg.version } } });
});
