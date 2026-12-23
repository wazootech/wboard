import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, spyOn, test } from "bun:test";
import { attach, attachedTask, harnessesPath, sessionsPath } from "@/commands/attach.ts";
import type { PresenceClient } from "@/presence/client.ts";
import type { PresenceInput } from "@/presence/types.ts";

test("a harness file that cannot be written fails neither the attach nor its --assign", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wboard-attach-"));
  // A folder where the file goes: every write to it fails.
  mkdirSync(harnessesPath(dir));
  const put = async (input: PresenceInput) => ({ ...input, login: "ada" });
  const client = { put } as unknown as PresenceClient;
  const presence = () => ({ client, server: "http://p", token: "t" });
  // GitHub answers 500, so --assign ends in its warning.
  const fetched = spyOn(globalThis, "fetch").mockImplementation(
    (async () => new Response("", { status: 500 })) as unknown as typeof fetch,
  );
  const warned = spyOn(process.stderr, "write").mockImplementation(() => true);
  try {
    await attach("acme/app#9", { session: "s1", harness: "wrapper", assign: true, clear: false }, { presence, dir });
    expect(attachedTask("s1", sessionsPath(dir))).toBe("acme/app#9");
    expect(warned.mock.calls.join("")).toContain("could not read acme/app#9 to assign it");
  } finally {
    fetched.mockRestore();
    warned.mockRestore();
  }
});
