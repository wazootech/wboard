import { expect, test } from "bun:test";
import { Refused } from "@/web/delegation-routes.ts";
import { handleRunApi, type RunActions } from "@/web/run-routes.ts";

const post = (path: string) => new Request(`https://board.test${path}`, { method: "POST", body: "{}" });
const actions = (recapture: RunActions["recapture"]): RunActions => ({ recapture });

test("a recapture from outside the page is refused before it reaches the action", async () => {
  let called = false;
  const api = actions(async () => void (called = true));
  const response = await handleRunApi(post("/api/runs/ws_1/recapture"), api, () => false);
  expect(response?.status).toBe(403);
  expect(called).toBe(false);
});

test("a refusal carries its status: 403 for a stranger, 409 for a settled run", async () => {
  for (const status of [403, 409] as const) {
    const api = actions(async () => {
      throw new Refused(status, "no");
    });
    expect((await handleRunApi(post("/api/runs/ws_1/recapture"), api, () => true))?.status).toBe(status);
  }
});

test("an accepted recapture answers 200, and other paths are not this route's", async () => {
  const seen: string[] = [];
  const api = actions(async (id) => void seen.push(id));
  expect((await handleRunApi(post("/api/runs/ws_1/recapture"), api, () => true))?.status).toBe(200);
  expect(seen).toEqual(["ws_1"]);
  expect(await handleRunApi(post("/api/delegations/x"), api, () => true)).toBeUndefined();
  expect((await handleRunApi(post("/api/runs/ws_1/other"), api, () => true))?.status).toBe(405);
});
