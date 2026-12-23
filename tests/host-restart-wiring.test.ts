import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { LOST } from "@/presence/run-wire.ts";
import { PresenceObject } from "@/worker/durable-object.ts";
import { WENT_QUIET } from "@/worker/host-runs.ts";
import { HOST_RUNS_PATH } from "@/worker/host-runs-route.ts";
import { ORG_HEADER } from "@/worker/route.ts";
import { memoryKv } from "./fixtures/memory-kv.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const MINUTE = 60_000;

test("the Durable Object reads a silent run's host as awake from the pings its runtime answered (#536)", async () => {
  const kv = memoryKv();
  const now = Date.now();
  const quiet = { since: now - 11 * MINUTE, at: now - MINUTE };
  const status = { state: "running" };
  kv.put("hostrun:hr_1", { login: "ada", machine: "box", lastAt: now - 45 * MINUTE, status, quiet });
  const runner = { id: "r", login: "ada", machine: "box", harnesses: [] };
  const tag = { kind: "runner", login: "ada", runner, registeredAt: 0 };
  const ws = { send: () => {}, deserializeAttachment: () => tag, serializeAttachment: () => {} };
  const state = {
    storage: { kv, sql: memorySql(), setAlarm: () => {}, deleteAlarm: () => {} },
    id: { name: "acme" },
    getWebSockets: () => [ws],
    getWebSocketAutoResponseTimestamp: () => new Date(),
  } as unknown as DurableObjectState;
  const request = new Request(`https://p${HOST_RUNS_PATH}hr_1`, { headers: { [ORG_HEADER]: "acme" } });
  const response = await new PresenceObject(state).fetch(request);
  expect(((await response.json()) as { status: { reason?: string } }).status.reason).toBe(WENT_QUIET);
});

test("`wboard host` says which runs it lost on Windows, and claims none elsewhere (#536)", async () => {
  const home = mkdtempSync(join(tmpdir(), "wboard-restart-"));
  const openPath = join(home, ".config", "wboard", "open-runs.json");
  mkdirSync(join(home, ".config", "wboard"), { recursive: true });
  // No process has an ID this high, so this entry is a gone host's.
  writeFileSync(openPath, JSON.stringify(["999999999:hr_1"]));
  const heard: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, srv) => (srv.upgrade(request) ? undefined : Response.json({ login: "ada" })),
    websocket: {
      message(ws, text) {
        heard.push(String(text));
        if (heard.length === 1) ws.send('{"type":"registered","id":"r1"}');
      },
    },
  });
  const config = join(home, "wboard.yml");
  const url = `http://127.0.0.1:${server.port}`;
  writeFileSync(
    config,
    JSON.stringify({
      org: "acme",
      sources: [{ search: "x" }],
      server: url,
      host: { root: home, harnesses: { x: ["x"] } },
    }),
  );
  const env = { ...process.env, HOME: home, USERPROFILE: home, GITHUB_TOKEN: "t" };
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  const proc = Bun.spawn([process.execPath, cli, "host", "--config", config], { env, stdout: "pipe", stderr: "pipe" });
  try {
    const windows = process.platform === "win32";
    while (heard.length < (windows ? 2 : 1) && proc.exitCode === null) await Bun.sleep(20);
    if (!windows) await Bun.sleep(500);
    const lost = { type: "status", id: "hr_1", state: "ended", failed: true, reason: LOST };
    expect(heard.slice(1).map((text) => JSON.parse(text))).toEqual(windows ? [lost] : []);
    const kept = windows ? [] : ["999999999:hr_1"];
    // The host clears the entry after it sends the status, so the file can lag behind what the server heard.
    const want = JSON.stringify(kept);
    for (let i = 0; i < 100 && readFileSync(openPath, "utf8") !== want; i++) await Bun.sleep(20);
    expect(readFileSync(openPath, "utf8")).toBe(want);
  } finally {
    proc.kill();
    await proc.exited;
    server.stop(true);
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
